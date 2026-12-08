export type OutputListener = (chunk: string) => void;

interface StreamBuffer {
  chunks: string[];
  bytes: number;
  listeners: Set<OutputListener>;
}

/**
 * Out-of-band bounded buffer for live PTY & command output.
 * Intentionally bypasses the SQLite durable event log so noisy command output never stalls persistence.
 */
export class CommandOutputHub {
  readonly #maxStreams: number;
  readonly #maxBytesPerStream: number;
  readonly #streams = new Map<string, StreamBuffer>();

  constructor(options: { readonly maxStreams?: number; readonly maxBytesPerStream?: number } = {}) {
    this.#maxStreams = options.maxStreams ?? 64;
    this.#maxBytesPerStream = options.maxBytesPerStream ?? 64 * 1024;
  }

  append(streamId: string, chunk: string): void {
    if (chunk.length === 0) return;
    const entry = this.#getOrCreate(streamId);
    const chunkBytes = Buffer.byteLength(chunk, 'utf8');

    if (chunkBytes >= this.#maxBytesPerStream) {
      const sliced = Buffer.from(chunk, 'utf8')
        .subarray(chunkBytes - this.#maxBytesPerStream)
        .toString('utf8');
      entry.chunks = [sliced];
      entry.bytes = Buffer.byteLength(sliced, 'utf8');
    } else {
      entry.chunks.push(chunk);
      entry.bytes += chunkBytes;
      while (entry.bytes > this.#maxBytesPerStream && entry.chunks.length > 0) {
        const dropped = entry.chunks.shift();
        if (dropped !== undefined) {
          entry.bytes -= Buffer.byteLength(dropped, 'utf8');
        }
      }
    }

    for (const listener of entry.listeners) {
      listener(chunk);
    }
  }

  getTail(streamId: string): string {
    const entry = this.#streams.get(streamId);
    return entry ? entry.chunks.join('') : '';
  }

  subscribe(streamId: string, listener: OutputListener): () => void {
    const entry = this.#getOrCreate(streamId);
    entry.listeners.add(listener);
    return () => {
      entry.listeners.delete(listener);
    };
  }

  remove(streamId: string): boolean {
    return this.#streams.delete(streamId);
  }

  get streamCount(): number {
    return this.#streams.size;
  }

  #getOrCreate(streamId: string): StreamBuffer {
    const existing = this.#streams.get(streamId);
    if (existing) {
      // Touch insertion order for LRU eviction
      this.#streams.delete(streamId);
      this.#streams.set(streamId, existing);
      return existing;
    }

    if (this.#streams.size >= this.#maxStreams) {
      const oldestKey = this.#streams.keys().next().value;
      if (oldestKey !== undefined) {
        this.#streams.delete(oldestKey);
      }
    }

    const created: StreamBuffer = { chunks: [], bytes: 0, listeners: new Set() };
    this.#streams.set(streamId, created);
    return created;
  }
}
