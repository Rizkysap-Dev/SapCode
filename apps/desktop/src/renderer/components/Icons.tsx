import React from 'react';

interface IconProps {
  readonly size?: number;
  readonly className?: string;
}

function baseProps(size = 16, className?: string): React.SVGProps<SVGSVGElement> {
  return {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.75,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
    ...(className !== undefined ? { className } : {}),
  };
}

export function IconFolder({ size, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" />
    </svg>
  );
}

export function IconFolderPlus({ size, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M12 10v6" />
      <path d="M9 13h6" />
      <path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" />
    </svg>
  );
}

export function IconMessage({ size, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z" />
    </svg>
  );
}

export function IconGitBranch({ size, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <line x1="6" x2="6" y1="3" y2="15" />
      <circle cx="18" cy="6" r="3" />
      <circle cx="6" cy="18" r="3" />
      <path d="M18 9a9 9 0 0 1-9 9" />
    </svg>
  );
}

export function IconBrain({ size, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z" />
      <path d="M12 5a3 3 0 1 1 5.997.125 4 4 0 0 1 2.526 5.77 4 4 0 0 1-.556 6.588A4 4 0 1 1 12 18Z" />
      <path d="M15 13a4.5 4.5 0 0 1-3-4 4.5 4.5 0 0 1-3 4" />
    </svg>
  );
}

export function IconCpu({ size, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <rect width="16" height="16" x="4" y="4" rx="2" />
      <rect width="6" height="6" x="9" y="9" rx="1" />
      <path d="M15 2v2M15 20v2M2 15h2M2 9h2M20 15h2M20 9h2M9 2v2M9 20v2" />
    </svg>
  );
}

export function IconWorkflow({ size, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <rect width="7" height="7" x="3" y="3" rx="1" />
      <rect width="7" height="7" x="14" y="3" rx="1" />
      <rect width="7" height="7" x="8.5" y="14" rx="1" />
      <path d="M6.5 10v2a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-2" />
      <path d="M12 13v1" />
    </svg>
  );
}

export function IconPuzzle({ size, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M19.439 7.85c-.049.322.059.648.289.878l1.568 1.568c.47.47.706 1.087.706 1.704s-.235 1.233-.706 1.704l-1.611 1.611a.98.98 0 0 1-.837.276c-.47-.07-.802-.48-.968-.925a2.501 2.501 0 1 0-3.214 3.214c.446.166.855.497.925.968a.979.979 0 0 1-.276.837l-1.61 1.61a2.404 2.404 0 0 1-1.705.707 2.402 2.402 0 0 1-1.704-.706l-1.568-1.568a1.026 1.026 0 0 0-.877-.29c-.493.074-.84.504-1.02.968a2.5 2.5 0 1 1-3.237-3.237c.464-.18.894-.527.967-1.02a1.026 1.026 0 0 0-.289-.877l-1.568-1.568A2.402 2.402 0 0 1 1.998 12c0-.617.236-1.234.706-1.704L4.23 8.77c.24-.24.581-.353.917-.303.515.077.877.528 1.073 1.01a2.5 2.5 0 1 0 3.259-3.259c-.482-.196-.933-.558-1.01-1.073-.05-.336.062-.676.303-.917l1.525-1.525A2.402 2.402 0 0 1 12 1.998c.617 0 1.234.236 1.704.706l1.568 1.568c.23.23.556.338.877.29.493-.074.84-.504 1.02-.968a2.5 2.5 0 1 1 3.237 3.237c-.464.18-.894.527-.967 1.02Z" />
    </svg>
  );
}

export function IconTerminal({ size, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <polyline points="4 17 10 11 4 5" />
      <line x1="12" x2="20" y1="19" y2="19" />
    </svg>
  );
}

export function IconSettings({ size, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

export function IconSearch({ size, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <circle cx="11" cy="11" r="8" />
      <path d="m21 21-4.3-4.3" />
    </svg>
  );
}

export function IconSend({ size, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <path d="m5 12 7-7 7 7" />
      <path d="M12 19V5" />
    </svg>
  );
}

export function IconStop({ size, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <rect width="12" height="12" x="6" y="6" rx="2" fill="currentColor" />
    </svg>
  );
}

export function IconCopy({ size, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <rect width="14" height="14" x="8" y="8" rx="2" ry="2" />
      <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
    </svg>
  );
}

export function IconCheck({ size, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M20 6 9 17l-5-5" />
    </svg>
  );
}

export function IconChevronRight({ size, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <path d="m9 18 6-6-6-6" />
    </svg>
  );
}

export function IconChevronDown({ size, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

export function IconTrash({ size, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M3 6h18" />
      <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
      <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
    </svg>
  );
}

export function IconPencil({ size, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z" />
    </svg>
  );
}

export function IconShield({ size, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" />
    </svg>
  );
}

export function IconSparkles({ size, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z" />
    </svg>
  );
}

export function IconSun({ size, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
    </svg>
  );
}

export function IconMoon({ size, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
    </svg>
  );
}

export function IconPanelRight({ size, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <rect width="18" height="18" x="3" y="3" rx="2" />
      <path d="M15 3v18" />
    </svg>
  );
}

export function IconPlus({ size, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M5 12h14" />
      <path d="M12 5v14" />
    </svg>
  );
}

export function IconRefresh({ size, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" />
      <path d="M21 3v5h-5" />
      <path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" />
      <path d="M8 16H3v5" />
    </svg>
  );
}

export function IconWrench({ size, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z" />
    </svg>
  );
}

export function IconX({ size, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M18 6 6 18" />
      <path d="m6 6 12 12" />
    </svg>
  );
}

export function IconAlert({ size, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" />
      <path d="M12 9v4" />
      <path d="M12 17h.01" />
    </svg>
  );
}

export function SapCodeMark({ size = 16, className }: IconProps): React.ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      {...(className !== undefined ? { className } : {})}
    >
      <rect x="5" y="6.75" width="13" height="7" rx="3.5" fill="currentColor" />
      <circle cx="23.5" cy="10.25" r="3.5" fill="var(--brand)" />
      <circle cx="8.5" cy="21.75" r="2.5" stroke="currentColor" strokeWidth="2" />
      <rect x="14" y="18.25" width="13" height="7" rx="3.5" fill="currentColor" />
    </svg>
  );
}

export function IconPanelLeft({ size, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <rect width="18" height="18" x="3" y="3" rx="2" />
      <path d="M9 3v18" />
    </svg>
  );
}

export function IconPanelBottom({ size, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <rect width="18" height="18" x="3" y="3" rx="2" />
      <path d="M3 15h18" />
    </svg>
  );
}

export function IconGitCompare({ size, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <circle cx="18" cy="18" r="3" />
      <circle cx="6" cy="6" r="3" />
      <path d="M13 6h3a2 2 0 0 1 2 2v7" />
      <path d="M11 18H8a2 2 0 0 1-2-2V9" />
    </svg>
  );
}

export function IconGitMerge({ size, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <circle cx="18" cy="18" r="3" />
      <circle cx="6" cy="6" r="3" />
      <path d="M6 21V9a9 9 0 0 0 9 9" />
    </svg>
  );
}

export function IconFileCode({ size, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
      <path d="M14 2v4a2 2 0 0 0 2 2h4" />
      <path d="m10 13-2 2 2 2" />
      <path d="m14 17 2-2-2-2" />
    </svg>
  );
}

export function IconArrowUp({ size, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <path d="m5 12 7-7 7 7" />
      <path d="M12 19V5" />
    </svg>
  );
}

export function IconArrowRight({ size, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M5 12h14" />
      <path d="m12 5 7 7-7 7" />
    </svg>
  );
}

export function IconDatabase({ size, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <ellipse cx="12" cy="5" rx="9" ry="3" />
      <path d="M3 5v14a9 3 0 0 0 18 0V5" />
      <path d="M3 12a9 3 0 0 0 18 0" />
    </svg>
  );
}

export function IconBot({ size, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M12 8V4H8" />
      <rect width="16" height="12" x="4" y="8" rx="2" />
      <path d="M2 14h2" />
      <path d="M20 14h2" />
      <path d="M15 13v2" />
      <path d="M9 13v2" />
    </svg>
  );
}

export function IconBlocks({ size, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <rect width="7" height="7" x="14" y="3" rx="1" />
      <path d="M10 21V8a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-5a1 1 0 0 0-1-1H3" />
    </svg>
  );
}

export function IconRotateCcw({ size, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
      <path d="M3 3v5h5" />
    </svg>
  );
}

export function IconGlobe({ size, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <circle cx="12" cy="12" r="10" />
      <path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20" />
      <path d="M2 12h20" />
    </svg>
  );
}

export function IconPlay({ size, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <polygon points="6 3 20 12 6 21 6 3" />
    </svg>
  );
}

export function IconColumns({ size, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <rect width="18" height="18" x="3" y="3" rx="2" />
      <path d="M12 3v18" />
    </svg>
  );
}

export function IconLock({ size, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <rect width="18" height="11" x="3" y="11" rx="2" ry="2" />
      <path d="M7 11V7a5 5 0 0 1 10 0v4" />
    </svg>
  );
}

export function IconUnlock({ size, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <rect width="18" height="11" x="3" y="11" rx="2" ry="2" />
      <path d="M7 11V7a5 5 0 0 1 9.9-1" />
    </svg>
  );
}

export function IconPin({ size, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M12 17v5" />
      <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
    </svg>
  );
}

export function IconServer({ size, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <rect width="20" height="8" x="2" y="2" rx="2" ry="2" />
      <rect width="20" height="8" x="2" y="14" rx="2" ry="2" />
      <line x1="6" x2="6.01" y1="6" y2="6" />
      <line x1="6" x2="6.01" y1="18" y2="18" />
    </svg>
  );
}

export function IconActivity({ size, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2" />
    </svg>
  );
}

export function IconSliders({ size, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <line x1="21" x2="14" y1="4" y2="4" />
      <line x1="10" x2="3" y1="4" y2="4" />
      <line x1="21" x2="12" y1="12" y2="12" />
      <line x1="8" x2="3" y1="12" y2="12" />
      <line x1="21" x2="16" y1="20" y2="20" />
      <line x1="12" x2="3" y1="20" y2="20" />
      <line x1="14" x2="14" y1="2" y2="6" />
      <line x1="8" x2="8" y1="10" y2="14" />
      <line x1="16" x2="16" y1="18" y2="22" />
    </svg>
  );
}

export function IconExternalLink({ size, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M15 3h6v6" />
      <path d="M10 14 21 3" />
      <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
    </svg>
  );
}

export function IconPaperclip({ size, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48" />
    </svg>
  );
}

export function IconDownload({ size, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="7 10 12 15 17 10" />
      <line x1="12" x2="12" y1="15" y2="3" />
    </svg>
  );
}

export function IconProviderClaude({ size = 14, className }: IconProps): React.ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      {...(className !== undefined ? { className } : {})}
    >
      <path d="M12 1.5L13.5 8.8L19.4 4.6L15.2 10.5L22.5 12L15.2 13.5L19.4 19.4L13.5 15.2L12 22.5L10.5 15.2L4.6 19.4L8.8 13.5L1.5 12L8.8 10.5L4.6 4.6L10.5 8.8Z" />
    </svg>
  );
}

export function IconProviderCodex({ size = 14, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)} strokeWidth={1.6}>
      <path d="M12 2L16.5 4.6V9.8L12 12.4L7.5 9.8V4.6L12 2Z" />
      <path d="M16.5 9.8L21 12.4V17.6L16.5 20.2L12 17.6V12.4L16.5 9.8Z" />
      <path d="M7.5 9.8L12 12.4V17.6L7.5 20.2L3 17.6V12.4L7.5 9.8Z" />
    </svg>
  );
}

export function IconProviderGemini({ size = 14, className }: IconProps): React.ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      {...(className !== undefined ? { className } : {})}
    >
      <path d="M12 2C12 7.5 16.5 12 22 12C16.5 12 12 16.5 12 22C12 16.5 7.5 12 2 12C7.5 12 12 7.5 12 2Z" />
    </svg>
  );
}

export function IconProviderOllama({ size = 14, className }: IconProps): React.ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      {...(className !== undefined ? { className } : {})}
    >
      <rect x="4.5" y="2" width="4" height="8" rx="2" fill="currentColor" />
      <rect x="15.5" y="2" width="4" height="8" rx="2" fill="currentColor" />
      <rect x="3" y="7.5" width="18" height="13.5" rx="6.5" fill="currentColor" />
      <circle cx="8.5" cy="13.5" r="1.5" fill="var(--bg-elevated)" />
      <circle cx="15.5" cy="13.5" r="1.5" fill="var(--bg-elevated)" />
    </svg>
  );
}

export function IconProviderVllm({ size = 14, className }: IconProps): React.ReactElement {
  return <IconServer size={size} {...(className !== undefined ? { className } : {})} />;
}

export function IconProviderGitHub({ size = 14, className }: IconProps): React.ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      {...(className !== undefined ? { className } : {})}
    >
      <path d="M12 2C6.48 2 2 6.58 2 12.26C2 16.8 4.87 20.64 8.84 22C9.34 22.09 9.52 21.78 9.52 21.51C9.52 21.27 9.51 20.47 9.51 19.62C7 20.09 6.35 19 6.15 18.43C6.04 18.14 5.55 17.24 5.12 17C4.77 16.81 4.27 16.34 5.11 16.33C5.9 16.32 6.46 17.07 6.65 17.38C7.55 18.92 8.99 18.49 9.56 18.22C9.65 17.55 9.92 17.1 10.21 16.84C7.99 16.58 5.66 15.7 5.66 11.79C5.66 10.68 6.05 9.76 6.69 9.05C6.59 8.79 6.24 7.74 6.79 6.33C6.79 6.33 7.63 6.06 9.54 7.38C10.34 7.15 11.19 7.04 12.04 7.04C12.89 7.04 13.74 7.15 14.54 7.38C16.45 6.05 17.29 6.33 17.29 6.33C17.84 7.74 17.49 8.79 17.39 9.05C18.03 9.76 18.42 10.67 18.42 11.79C18.42 15.71 16.08 16.58 13.85 16.84C14.22 17.16 14.54 17.78 14.54 18.74C14.54 20.12 14.53 21.23 14.53 21.51C14.53 21.78 14.71 22.1 15.22 22C19.18 20.64 22.04 16.79 22.04 12.26C22.04 6.58 17.55 2 12 2Z" />
    </svg>
  );
}

export function IconProviderAntigravity({ size = 14, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)} strokeWidth={1.7}>
      <path d="M12 3L4.5 19.5L12 15.5L19.5 19.5L12 3Z" />
      <circle cx="12" cy="11" r="1.5" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function IconProviderCursor({ size = 14, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)} strokeWidth={1.7}>
      <path d="M5 3.5L19.5 11L12.5 13.5L10 20.5L5 3.5Z" />
    </svg>
  );
}

export function IconProviderKiro({ size = 14, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)} strokeWidth={1.7}>
      <path d="M7 4v16" />
      <path d="M18 4L9.5 12L18 20" />
    </svg>
  );
}

export function IconProviderCopilot({ size = 14, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)} strokeWidth={1.7}>
      <rect x="3" y="7" width="18" height="10" rx="5" />
      <circle cx="9" cy="12" r="1.5" fill="currentColor" stroke="none" />
      <circle cx="15" cy="12" r="1.5" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function IconProviderOpenCode({ size = 14, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)} strokeWidth={1.7}>
      <path d="m8 8-4 4 4 4" />
      <path d="m16 8 4 4-4 4" />
      <path d="m13 6-2 12" />
    </svg>
  );
}

export function IconProviderPostgres({ size = 14, className }: IconProps): React.ReactElement {
  return <IconDatabase size={size} {...(className !== undefined ? { className } : {})} />;
}

export function IconProviderFS({ size = 14, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" />
      <rect width="6" height="5" x="9" y="11" rx="1" />
      <path d="M10.5 11V9.5a1.5 1.5 0 0 1 3 0V11" />
    </svg>
  );
}

export function IconRoleOrchestrator({ size = 14, className }: IconProps): React.ReactElement {
  return <IconGitBranch size={size} {...(className !== undefined ? { className } : {})} />;
}

export function IconRoleArchitect({ size = 14, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <circle cx="12" cy="12" r="9" />
      <polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76" />
    </svg>
  );
}

export function IconRoleBackend({ size = 14, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <polygon points="12 2 2 7 12 12 22 7 12 2" />
      <polyline points="2 12 12 17 22 12" />
      <polyline points="2 17 12 22 22 17" />
    </svg>
  );
}

export function IconRoleUI({ size = 14, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <rect width="18" height="18" x="3" y="3" rx="2" />
      <path d="M3 9h18" />
      <path d="M9 21V9" />
    </svg>
  );
}

export function IconRoleSecurity({ size = 14, className }: IconProps): React.ReactElement {
  return <IconShield size={size} {...(className !== undefined ? { className } : {})} />;
}

export function IconRoleQA({ size = 14, className }: IconProps): React.ReactElement {
  return (
    <svg {...baseProps(size, className)}>
      <circle cx="12" cy="12" r="9" />
      <path d="m9 12 2 2 4-4" />
    </svg>
  );
}

interface AgentMarkBadgeProps {
  readonly runtimeId: string;
  readonly size?: number;
  readonly className?: string;
}

export function AgentMarkBadge({
  runtimeId,
  size = 20,
  className,
}: AgentMarkBadgeProps): React.ReactElement {
  const key = runtimeId.toLowerCase();
  const iconSize = Math.max(11, Math.round(size * 0.58));

  let glyph: React.ReactElement;
  let tone = 'pmark-default';
  if (key.includes('antigravity') || key.includes('agy')) {
    glyph = <IconProviderAntigravity size={iconSize} />;
    tone = 'pmark-antigravity';
  } else if (key.includes('claude') || key.includes('anthropic')) {
    glyph = <IconProviderClaude size={iconSize} />;
    tone = 'pmark-claude';
  } else if (key.includes('codex') || key.includes('openai')) {
    glyph = <IconProviderCodex size={iconSize} />;
    tone = 'pmark-codex';
  } else if (key.includes('cursor')) {
    glyph = <IconProviderCursor size={iconSize} />;
    tone = 'pmark-codex';
  } else if (key.includes('kiro')) {
    glyph = <IconProviderKiro size={iconSize} />;
    tone = 'pmark-codex';
  } else if (key.includes('copilot')) {
    glyph = <IconProviderCopilot size={iconSize} />;
    tone = 'pmark-codex';
  } else if (key.includes('opencode')) {
    glyph = <IconProviderOpenCode size={iconSize} />;
    tone = 'pmark-codex';
  } else if (key.includes('gemini') || key.includes('google') || key.includes('acp')) {
    glyph = <IconProviderGemini size={iconSize} />;
    tone = 'pmark-gemini';
  } else if (key.includes('ollama')) {
    glyph = <IconProviderOllama size={iconSize} />;
    tone = 'pmark-ollama';
  } else if (key.includes('vllm') || key.includes('local') || key.includes('lm')) {
    glyph = <IconProviderVllm size={iconSize} />;
    tone = 'pmark-ollama';
  } else if (key.includes('github')) {
    glyph = <IconProviderGitHub size={iconSize} />;
    tone = 'pmark-codex';
  } else if (key.includes('postgres') || key.includes('pg') || key.includes('sql')) {
    glyph = <IconProviderPostgres size={iconSize} />;
    tone = 'pmark-gemini';
  } else if (key.includes('file') || key.includes('fs')) {
    glyph = <IconProviderFS size={iconSize} />;
    tone = 'pmark-default';
  } else {
    glyph = <IconCpu size={iconSize} />;
  }

  return (
    <span
      className={['agent-mark-badge', tone, className].filter(Boolean).join(' ')}
      style={{ width: `${size}px`, height: `${size}px` }}
      aria-hidden="true"
    >
      {glyph}
    </span>
  );
}

interface RoleMarkBadgeProps {
  readonly role: string;
  readonly size?: number;
  readonly className?: string;
}

export function RoleMarkBadge({
  role,
  size = 20,
  className,
}: RoleMarkBadgeProps): React.ReactElement {
  const key = role.toLowerCase();
  const iconSize = Math.max(11, Math.round(size * 0.58));

  let glyph: React.ReactElement;
  if (key.includes('orch') || key.includes('swarm') || key.includes('synth')) {
    glyph = <IconRoleOrchestrator size={iconSize} />;
  } else if (key.includes('arch') || key.includes('plan')) {
    glyph = <IconRoleArchitect size={iconSize} />;
  } else if (key.includes('back') || key.includes('core') || key.includes('api')) {
    glyph = <IconRoleBackend size={iconSize} />;
  } else if (key.includes('ui') || key.includes('front') || key.includes('desk')) {
    glyph = <IconRoleUI size={iconSize} />;
  } else if (key.includes('sec') || key.includes('audit') || key.includes('guard')) {
    glyph = <IconRoleSecurity size={iconSize} />;
  } else {
    glyph = <IconRoleQA size={iconSize} />;
  }

  return (
    <span
      className={className ? `agent-mark-badge ${className}` : 'agent-mark-badge'}
      style={{ width: `${size}px`, height: `${size}px` }}
      aria-hidden="true"
    >
      {glyph}
    </span>
  );
}
