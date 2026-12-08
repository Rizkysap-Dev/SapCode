use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::io::{self, BufRead, Read, Write};
use std::sync::{Arc, Mutex};
use std::thread;

const MAX_SNAPSHOT_BYTES: usize = 256 * 1024;

#[derive(Debug, Deserialize, PartialEq)]
#[serde(tag = "op", rename_all = "snake_case")]
enum Request {
    Spawn {
        id: String,
        cmd: String,
        cwd: Option<String>,
        cols: u16,
        rows: u16,
    },
    Write {
        id: String,
        data: String,
    },
    Resize {
        id: String,
        cols: u16,
        rows: u16,
    },
    Snapshot {
        id: String,
    },
    KillTree {
        id: String,
    },
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(tag = "event", rename_all = "snake_case")]
enum Event {
    Spawned { id: String, pid: Option<u32> },
    Data { id: String, data: String },
    Snapshot { id: String, data: String },
    Killed { id: String, pid: Option<u32> },
    Exit { id: String, code: u32 },
    Error { id: String, message: String },
}

struct BoundedRing {
    cap: usize,
    buf: VecDeque<u8>,
}

impl BoundedRing {
    fn new(cap: usize) -> Self {
        Self {
            cap,
            buf: VecDeque::with_capacity(cap.min(4096)),
        }
    }

    fn push_bytes(&mut self, bytes: &[u8]) {
        if bytes.len() >= self.cap {
            self.buf.clear();
            let start = bytes.len() - self.cap;
            self.buf.extend(&bytes[start..]);
            return;
        }
        let excess = (self.buf.len() + bytes.len()).saturating_sub(self.cap);
        for _ in 0..excess {
            self.buf.pop_front();
        }
        self.buf.extend(bytes);
    }

    fn to_utf8_lossy(&self) -> String {
        let slice: Vec<u8> = self.buf.iter().copied().collect();
        String::from_utf8_lossy(&slice).to_string()
    }
}

struct Session {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    child: Box<dyn Child + Send + Sync>,
    pid: Option<u32>,
    ring: Arc<Mutex<BoundedRing>>,
}

fn emit(out: &Arc<Mutex<io::Stdout>>, ev: Event) {
    if let Ok(mut guard) = out.lock() {
        let _ = serde_json::to_writer(&mut *guard, &ev);
        let _ = guard.write_all(b"\n");
        let _ = guard.flush();
    }
}

fn default_shell() -> &'static str {
    if cfg!(windows) {
        "cmd.exe"
    } else {
        "/bin/sh"
    }
}

fn main() {
    let pty_system = native_pty_system();
    let sessions: Arc<Mutex<HashMap<String, Session>>> = Arc::new(Mutex::new(HashMap::new()));
    let stdout = Arc::new(Mutex::new(io::stdout()));

    let stdin = io::stdin();
    for line_res in stdin.lock().lines() {
        let Ok(line) = line_res else { break };
        if line.trim().is_empty() {
            continue;
        }
        let req: Request = match serde_json::from_str(&line) {
            Ok(r) => r,
            Err(e) => {
                emit(
                    &stdout,
                    Event::Error {
                        id: "protocol".into(),
                        message: e.to_string(),
                    },
                );
                continue;
            }
        };

        match req {
            Request::Spawn {
                id,
                cmd,
                cwd,
                cols,
                rows,
            } => {
                let pair = match pty_system.openpty(PtySize {
                    rows,
                    cols,
                    pixel_width: 0,
                    pixel_height: 0,
                }) {
                    Ok(p) => p,
                    Err(e) => {
                        emit(
                            &stdout,
                            Event::Error {
                                id,
                                message: e.to_string(),
                            },
                        );
                        continue;
                    }
                };
                let mut command = CommandBuilder::new(default_shell());
                if cfg!(windows) {
                    command.arg("/C");
                } else {
                    command.arg("-c");
                }
                command.arg(cmd);
                if let Some(dir) = cwd {
                    command.cwd(dir);
                }

                let child = match pair.slave.spawn_command(command) {
                    Ok(c) => c,
                    Err(e) => {
                        emit(
                            &stdout,
                            Event::Error {
                                id,
                                message: e.to_string(),
                            },
                        );
                        continue;
                    }
                };
                drop(pair.slave);

                let pid = child.process_id();
                let mut reader = match pair.master.try_clone_reader() {
                    Ok(r) => r,
                    Err(e) => {
                        emit(
                            &stdout,
                            Event::Error {
                                id,
                                message: e.to_string(),
                            },
                        );
                        continue;
                    }
                };
                let writer = match pair.master.take_writer() {
                    Ok(w) => w,
                    Err(e) => {
                        emit(
                            &stdout,
                            Event::Error {
                                id,
                                message: e.to_string(),
                            },
                        );
                        continue;
                    }
                };

                let ring = Arc::new(Mutex::new(BoundedRing::new(MAX_SNAPSHOT_BYTES)));
                {
                    let mut map = sessions.lock().unwrap();
                    map.insert(
                        id.clone(),
                        Session {
                            master: pair.master,
                            writer,
                            child,
                            pid,
                            ring: Arc::clone(&ring),
                        },
                    );
                }
                emit(&stdout, Event::Spawned { id: id.clone(), pid });

                let out_clone = Arc::clone(&stdout);
                let sessions_clone = Arc::clone(&sessions);
                let id_clone = id.clone();
                thread::spawn(move || {
                    let mut buf = [0u8; 8192];
                    loop {
                        match reader.read(&mut buf) {
                            Ok(0) | Err(_) => break,
                            Ok(n) => {
                                let chunk = &buf[..n];
                                if let Ok(mut r) = ring.lock() {
                                    r.push_bytes(chunk);
                                }
                                let text = String::from_utf8_lossy(chunk).to_string();
                                emit(
                                    &out_clone,
                                    Event::Data {
                                        id: id_clone.clone(),
                                        data: text,
                                    },
                                );
                            }
                        }
                    }
                    let exit_code = {
                        let mut map = sessions_clone.lock().unwrap();
                        if let Some(mut s) = map.remove(&id_clone) {
                            s.child.wait().map(|st| st.exit_code()).unwrap_or(1)
                        } else {
                            0
                        }
                    };
                    emit(
                        &out_clone,
                        Event::Exit {
                            id: id_clone,
                            code: exit_code,
                        },
                    );
                });
            }
            Request::Write { id, data } => {
                let mut map = sessions.lock().unwrap();
                if let Some(s) = map.get_mut(&id) {
                    let _ = s.writer.write_all(data.as_bytes());
                    let _ = s.writer.flush();
                }
            }
            Request::Resize { id, cols, rows } => {
                let map = sessions.lock().unwrap();
                if let Some(s) = map.get(&id) {
                    let _ = s.master.resize(PtySize {
                        rows,
                        cols,
                        pixel_width: 0,
                        pixel_height: 0,
                    });
                }
            }
            Request::Snapshot { id } => {
                let map = sessions.lock().unwrap();
                if let Some(s) = map.get(&id) {
                    let data = s
                        .ring
                        .lock()
                        .map(|r| r.to_utf8_lossy())
                        .unwrap_or_default();
                    emit(&stdout, Event::Snapshot { id, data });
                } else {
                    emit(
                        &stdout,
                        Event::Error {
                            id,
                            message: "SESSION_NOT_FOUND".into(),
                        },
                    );
                }
            }
            Request::KillTree { id } => {
                let mut map = sessions.lock().unwrap();
                if let Some(mut s) = map.remove(&id) {
                    let pid = s.pid;
                    #[cfg(unix)]
                    if let Some(p) = pid {
                        unsafe {
                            libc::kill(-(p as libc::pid_t), libc::SIGKILL);
                        }
                    }
                    let _ = s.child.kill();
                    let _ = s.child.wait();
                    emit(&stdout, Event::Killed { id, pid });
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ring_buffer_truncates_to_capacity_preserving_tail() {
        let mut ring = BoundedRing::new(8);
        ring.push_bytes(b"hello ");
        ring.push_bytes(b"world!");
        assert_eq!(ring.to_utf8_lossy(), "o world!");

        ring.push_bytes(b"0123456789");
        assert_eq!(ring.to_utf8_lossy(), "23456789");
    }

    #[test]
    fn parses_protocol_requests_cleanly() {
        let req: Request = serde_json::from_str(
            r#"{"op":"spawn","id":"pty-1","cmd":"echo ok","cwd":"/tmp","cols":80,"rows":24}"#,
        )
        .expect("request should parse");
        assert_eq!(
            req,
            Request::Spawn {
                id: "pty-1".into(),
                cmd: "echo ok".into(),
                cwd: Some("/tmp".into()),
                cols: 80,
                rows: 24
            }
        );
    }
}
