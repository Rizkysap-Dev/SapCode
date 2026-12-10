import type {
  AgentHealth,
  AgentLoginFlowResponse,
  AgentModelOption,
  AgentProtocol,
  AgentReasoningEffort,
  AgentUsageWindow,
  CapabilityMatrix,
  EventEnvelopeV1,
  IsolationTier,
  PermissionProfile,
} from '@sapcode/contracts';

export type AgentEventListener = (event: EventEnvelopeV1) => void;

export interface AgentHistoryMessage {
  readonly role: 'user' | 'assistant';
  readonly content: string;
}

export interface AgentMessageAttachment {
  readonly name: string;
  readonly mimeType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
  readonly dataBase64: string;
}

export interface AgentSendOptions {
  readonly attachments?: readonly AgentMessageAttachment[];
}

export interface AgentSessionConfig {
  readonly sessionId: string;
  readonly projectId?: string;
  readonly cwd: string;
  readonly model?: string;
  readonly effort?: AgentReasoningEffort;
  readonly resumeProviderSessionId?: string;
  readonly policyProfile: PermissionProfile;
  readonly isolationTier?: IsolationTier;
  readonly env?: Record<string, string>;
  readonly initialHistory?: readonly AgentHistoryMessage[];
}

export interface AgentSessionHandle {
  readonly sessionId: string;
  readonly runtimeId: string;
  readonly providerSessionId?: string;
}

export interface ApprovalResponseInput {
  readonly approvalId: string;
  readonly actionDigest: string;
  readonly decision: 'allow' | 'deny';
  readonly decidedBy: string;
}

export interface AgentAdapter {
  readonly runtimeId: string;
  readonly displayName: string;
  readonly protocol: AgentProtocol;
  readonly source?: 'builtin' | 'custom-acp' | 'native-http';
  readonly subscriptionSupported?: boolean;
  readonly loginCommand?: readonly string[];
  discoverCapabilities(): CapabilityMatrix;
  healthCheck(): Promise<AgentHealth>;
  listModelOptions?(): Promise<AgentModelOption[]>;
  readUsageLimits?(): Promise<AgentUsageWindow[]>;
  startLogin?(): Promise<AgentLoginFlowResponse>;
  steerTurn?(sessionId: string, prompt: string): Promise<void>;
  setProfileHome?(homeDir: string | undefined): void;
  getProfileHome?(): string | undefined;
  createSession(config: AgentSessionConfig): Promise<AgentSessionHandle>;
  sendMessage(
    sessionId: string,
    prompt: string,
    onEvent: AgentEventListener,
    options?: AgentSendOptions,
  ): Promise<void>;
  respondToApproval(sessionId: string, response: ApprovalResponseInput): Promise<void>;
  cancel(sessionId: string): Promise<void>;
  dispose(sessionId: string): Promise<void>;
}
