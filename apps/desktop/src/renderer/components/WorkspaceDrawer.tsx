import React, { useEffect, useState } from 'react';
import type {
  AgentDescriptor,
  FailoverStatusResponse,
  GitStatus,
  Project,
  ProjectConfigResponse,
  ProjectScript,
  SubscriptionAccountProfile,
  WorktreeInfo,
} from '@sapcode/contracts';
import type { CoreApiClient, ExternalIdeKind } from '../api.js';
import { ExtensionsHubView } from './ExtensionsHubView.js';
import { FileExplorerEditor } from './FileExplorerEditor.js';
import { GitWorkbench } from './GitWorkbench.js';
import { MemoryCenterView } from './MemoryCenterView.js';
import { SwarmBotsView } from './SwarmBotsView.js';
import { SystemSettingsView } from './SystemSettingsView.js';
import { TerminalPanel } from './TerminalPanel.js';
import { WebPreviewPanel } from './WebPreviewPanel.js';
import { WorkflowCanvasView } from './WorkflowCanvasView.js';

export type DrawerTab =
  | 'files'
  | 'git'
  | 'preview'
  | 'terminal'
  | 'memory'
  | 'agents'
  | 'workflows'
  | 'extensions'
  | 'system';

interface WorkspaceDrawerProps {
  readonly api: CoreApiClient | null;
  readonly project: Project | null;
  readonly agents: readonly AgentDescriptor[];
  readonly worktrees?: readonly WorktreeInfo[];
  readonly subscriptionAccounts?: readonly SubscriptionAccountProfile[];
  readonly projectConfig?: ProjectConfigResponse | null;
  readonly onProjectConfigSaved?: (cfg: ProjectConfigResponse) => void;
  readonly onRunProjectScript?: (script: ProjectScript) => Promise<void>;
  readonly onFailoverChanged?: (status: FailoverStatusResponse) => void;
  readonly ptyId: string | null;
  readonly onPtyCreated: (ptyId: string) => void;
  readonly onPtyClosed: () => void;
  readonly onError: (msg: string) => void;
  readonly width?: number;
  readonly inspectorOnly?: boolean;
  readonly forcedTab?: DrawerTab;
  readonly theme?: 'dark' | 'light';
  readonly onToggleTheme?: () => void;
  readonly onEmergencyStop?: () => void;
  readonly externalOpenRequest?: { readonly path: string; readonly nonce: number } | null;
  readonly searchFocusNonce?: number;
  readonly onOpenFileInEditor?: (relativePath: string) => void;
  readonly onGitStatusUpdated?: (status: GitStatus | null) => void;
  readonly onAgentsChanged?: () => void;
  readonly onStartProviderLogin?: (runtimeId: string) => Promise<void>;
}

export function WorkspaceDrawer(props: WorkspaceDrawerProps): React.ReactElement {
  const [activeTab, setActiveTab] = useState<DrawerTab>(props.forcedTab ?? 'git');
  const [selectedIde, setSelectedIde] = useState<ExternalIdeKind>('code');

  useEffect(() => {
    if (props.forcedTab) {
      setActiveTab(props.forcedTab);
    } else if (
      props.inspectorOnly &&
      activeTab !== 'files' &&
      activeTab !== 'git' &&
      activeTab !== 'preview' &&
      activeTab !== 'terminal'
    ) {
      setActiveTab('git');
    }
  }, [props.forcedTab, props.inspectorOnly, activeTab]);

  return (
    <section
      className={props.forcedTab && !props.inspectorOnly ? 'panel studio-full-page' : 'panel drawer-panel'}
      style={props.inspectorOnly && props.width !== undefined ? { width: `${props.width}px` } : undefined}
      aria-label="Workspace tools"
    >
      {!props.forcedTab ? (
        <div className="drawer-tabs">
          <div className="tab-group" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'git'}
              className={`tab-btn ${activeTab === 'git' ? 'active' : ''}`}
              onClick={() => setActiveTab('git')}
            >
              Combined Diff
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'files'}
              className={`tab-btn ${activeTab === 'files' ? 'active' : ''}`}
              onClick={() => setActiveTab('files')}
            >
              Files
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'preview'}
              className={`tab-btn ${activeTab === 'preview' ? 'active' : ''}`}
              onClick={() => setActiveTab('preview')}
            >
              Preview
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'terminal'}
              className={`tab-btn ${activeTab === 'terminal' ? 'active' : ''}`}
              onClick={() => setActiveTab('terminal')}
            >
              Terminal
            </button>
          </div>

          <div className="header-actions">
            <select
              aria-label="External IDE"
              value={selectedIde}
              onChange={(e) => setSelectedIde(e.target.value as ExternalIdeKind)}
            >
              <option value="code">VS Code</option>
              <option value="cursor">Cursor</option>
              <option value="zed">Zed</option>
              <option value="default">OS Default</option>
            </select>
            <button
              type="button"
              className="btn-secondary btn-xs"
              disabled={!props.project || !window.sapcodeDesktop?.openExternalIde}
              onClick={() => {
                if (!props.project || !window.sapcodeDesktop?.openExternalIde) return;
                void window.sapcodeDesktop
                  .openExternalIde({ targetPath: props.project.rootPath, ide: selectedIde })
                  .then((res) => {
                    if (!res.ok && res.error) {
                      props.onError(`External IDE launch failed: ${res.error}`);
                    }
                  });
              }}
            >
              Open IDE
            </button>
          </div>
        </div>
      ) : null}

      {activeTab === 'files' ? (
        <FileExplorerEditor
          api={props.api}
          project={props.project}
          externalOpenRequest={props.externalOpenRequest ?? null}
          {...(props.searchFocusNonce !== undefined
            ? { searchFocusNonce: props.searchFocusNonce }
            : {})}
          {...(props.theme !== undefined ? { theme: props.theme } : {})}
          onError={props.onError}
        />
      ) : null}

      {activeTab === 'git' ? (
        <GitWorkbench
          api={props.api}
          project={props.project}
          worktrees={props.worktrees ?? []}
          onOpenFileInEditor={(relPath) => {
            if (props.onOpenFileInEditor) {
              props.onOpenFileInEditor(relPath);
            } else {
              setActiveTab('files');
            }
          }}
          {...(props.onGitStatusUpdated !== undefined ? { onStatusUpdated: props.onGitStatusUpdated } : {})}
          onError={props.onError}
        />
      ) : null}

      {activeTab === 'preview' ? (
        <WebPreviewPanel
          project={props.project}
          {...(props.projectConfig?.config?.scripts !== undefined
            ? { scripts: props.projectConfig.config.scripts }
            : {})}
          {...(props.onRunProjectScript !== undefined
            ? { onRunProjectScript: props.onRunProjectScript }
            : {})}
          onError={props.onError}
        />
      ) : null}

      {activeTab === 'workflows' ? (
        <WorkflowCanvasView
          api={props.api}
          project={props.project}
          agents={props.agents}
          onError={props.onError}
        />
      ) : null}

      {activeTab === 'agents' ? (
        <SwarmBotsView
          api={props.api}
          project={props.project}
          agents={props.agents}
          onError={props.onError}
        />
      ) : null}

      {activeTab === 'memory' ? (
        <MemoryCenterView
          api={props.api}
          project={props.project}
          {...(props.onOpenFileInEditor !== undefined
            ? { onOpenFileInEditor: props.onOpenFileInEditor }
            : {})}
          onError={props.onError}
        />
      ) : null}

      {activeTab === 'extensions' ? (
        <ExtensionsHubView
          api={props.api}
          project={props.project}
          agents={props.agents}
          {...(props.onAgentsChanged !== undefined ? { onAgentsChanged: props.onAgentsChanged } : {})}
          {...(props.onStartProviderLogin !== undefined
            ? { onStartProviderLogin: props.onStartProviderLogin }
            : {})}
          onError={props.onError}
        />
      ) : null}

      {activeTab === 'system' ? (
        <SystemSettingsView
          api={props.api}
          project={props.project}
          agents={props.agents}
          {...(props.subscriptionAccounts !== undefined
            ? { subscriptionAccounts: props.subscriptionAccounts }
            : {})}
          {...(props.projectConfig !== undefined ? { projectConfig: props.projectConfig } : {})}
          {...(props.onProjectConfigSaved !== undefined
            ? { onProjectConfigSaved: props.onProjectConfigSaved }
            : {})}
          {...(props.onRunProjectScript !== undefined
            ? { onRunProjectScript: props.onRunProjectScript }
            : {})}
          {...(props.onFailoverChanged !== undefined
            ? { onFailoverChanged: props.onFailoverChanged }
            : {})}
          theme={props.theme ?? 'dark'}
          onToggleTheme={props.onToggleTheme ?? (() => undefined)}
          onEmergencyStop={props.onEmergencyStop ?? (() => undefined)}
          onError={props.onError}
        />
      ) : null}

      {activeTab === 'terminal' ? (
        <TerminalPanel
          api={props.api}
          ptyId={props.ptyId}
          projectId={props.project?.id ?? ''}
          {...(props.theme !== undefined ? { theme: props.theme } : {})}
          onPtyCreated={props.onPtyCreated}
          onPtyClosed={props.onPtyClosed}
        />
      ) : null}
    </section>
  );
}
