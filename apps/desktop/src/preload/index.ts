import { contextBridge, ipcRenderer } from 'electron';

export interface DesktopCoreConnection {
  readonly baseUrl: string;
  readonly wsBaseUrl: string;
  readonly token: string;
  readonly corePid: number;
}

export type ExternalIdeKind = 'code' | 'cursor' | 'zed' | 'default';

export interface SapCodeDesktopBridge {
  getCoreConnection(): Promise<DesktopCoreConnection>;
  notifyReady(payload: { readonly healthOk: boolean }): void;
  openExternalIde(payload: {
    readonly targetPath: string;
    readonly ide: ExternalIdeKind;
  }): Promise<{ readonly ok: boolean; readonly error?: string }>;
}

const bridge: SapCodeDesktopBridge = {
  getCoreConnection: () => ipcRenderer.invoke('sapcode:get-core-connection') as Promise<DesktopCoreConnection>,
  notifyReady: (payload) => {
    ipcRenderer.send('sapcode:ready', payload);
  },
  openExternalIde: (payload) =>
    ipcRenderer.invoke('sapcode:open-external-ide', payload) as Promise<{
      readonly ok: boolean;
      readonly error?: string;
    }>,
};

contextBridge.exposeInMainWorld('sapcodeDesktop', bridge);
