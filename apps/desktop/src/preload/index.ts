import { contextBridge, ipcRenderer } from 'electron';

export interface DesktopCoreConnection {
  readonly baseUrl: string;
  readonly wsBaseUrl: string;
  readonly token: string;
  readonly corePid: number;
}

export interface SapCodeDesktopBridge {
  getCoreConnection(): Promise<DesktopCoreConnection>;
  notifyReady(payload: { readonly healthOk: boolean }): void;
}

const bridge: SapCodeDesktopBridge = {
  getCoreConnection: () => ipcRenderer.invoke('sapcode:get-core-connection') as Promise<DesktopCoreConnection>,
  notifyReady: (payload) => {
    ipcRenderer.send('sapcode:ready', payload);
  },
};

contextBridge.exposeInMainWorld('sapcodeDesktop', bridge);
