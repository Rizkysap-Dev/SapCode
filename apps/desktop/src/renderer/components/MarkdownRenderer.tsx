import React, { useState } from 'react';
import { IconCheck, IconCopy } from './Icons.js';

type Block =
  | { readonly type: 'code'; readonly lang: string; readonly code: string }
  | { readonly type: 'heading'; readonly level: number; readonly text: string }
  | { readonly type: 'quote'; readonly text: string }
  | { readonly type: 'list'; readonly ordered: boolean; readonly items: readonly string[] }
  | { readonly type: 'paragraph'; readonly text: string };

function CodeBlockCard({ lang, code }: { readonly lang: string; readonly code: string }): React.ReactElement {
  const [copied, setCopied] = useState(false);

  function handleCopy(): void {
    void navigator.clipboard
      .writeText(code)
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1600);
      })
      .catch(() => undefined);
  }

  return (
    <div className="md-code-block">
      <div className="md-code-header">
        <span className="md-code-lang">{lang || 'text'}</span>
        <button
          type="button"
          className="md-copy-btn"
          aria-label={copied ? 'Copied code block' : 'Copy code block'}
          onClick={handleCopy}
        >
          {copied ? <IconCheck size={13} /> : <IconCopy size={13} />}
          <span>{copied ? 'Copied' : 'Copy'}</span>
        </button>
      </div>
      <pre className="md-code-pre">
        <code>{code}</code>
      </pre>
    </div>
  );
}

function renderInline(text: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const tokenRe = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*|\[[^\]]+\]\(https?:\/\/[^)\s]+\))/gu;
  let lastIndex = 0;
  let keyIdx = 0;
  let match: RegExpExecArray | null = tokenRe.exec(text);

  while (match !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <code key={keyIdx++} className="md-inline-code">
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(<strong key={keyIdx++}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith('*') && token.endsWith('*')) {
      nodes.push(<em key={keyIdx++}>{token.slice(1, -1)}</em>);
    } else if (token.startsWith('[')) {
      const sep = token.indexOf('](');
      if (sep !== -1) {
        const label = token.slice(1, sep);
        const href = token.slice(sep + 2, -1);
        nodes.push(
          <a key={keyIdx++} href={href} target="_blank" rel="noreferrer noopener" className="md-link">
            {label}
          </a>,
        );
      } else {
        nodes.push(token);
      }
    }
    lastIndex = tokenRe.lastIndex;
    match = tokenRe.exec(text);
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

function parseBlocks(markdown: string): Block[] {
  const blocks: Block[] = [];
  const lines = markdown.replace(/\r\n/gu, '\n').split('\n');
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? '';
    const trimmed = line.trim();

    if (trimmed.startsWith('```')) {
      const lang = trimmed.slice(3).trim();
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !(lines[i] ?? '').trim().startsWith('```')) {
        codeLines.push(lines[i] ?? '');
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({ type: 'code', lang, code: codeLines.join('\n') });
      continue;
    }

    if (trimmed.length === 0) {
      i += 1;
      continue;
    }

    const headingMatch = /^(#{1,3})\s+(.+)$/u.exec(trimmed);
    if (headingMatch && headingMatch[1] && headingMatch[2]) {
      blocks.push({
        type: 'heading',
        level: headingMatch[1].length,
        text: headingMatch[2],
      });
      i += 1;
      continue;
    }

    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && (lines[i] ?? '').trim().startsWith('>')) {
        quoteLines.push((lines[i] ?? '').trim().replace(/^>\s?/u, ''));
        i += 1;
      }
      blocks.push({ type: 'quote', text: quoteLines.join('\n') });
      continue;
    }

    if (/^[-*]\s+/u.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*]\s+/u.test((lines[i] ?? '').trim())) {
        items.push((lines[i] ?? '').trim().replace(/^[-*]\s+/u, ''));
        i += 1;
      }
      blocks.push({ type: 'list', ordered: false, items });
      continue;
    }

    if (/^\d+\.\s+/u.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/u.test((lines[i] ?? '').trim())) {
        items.push((lines[i] ?? '').trim().replace(/^\d+\.\s+/u, ''));
        i += 1;
      }
      blocks.push({ type: 'list', ordered: true, items });
      continue;
    }

    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = (lines[i] ?? '').trim();
      if (
        cur.length === 0 ||
        cur.startsWith('```') ||
        /^#{1,3}\s+/u.test(cur) ||
        cur.startsWith('>') ||
        /^[-*]\s+/u.test(cur) ||
        /^\d+\.\s+/u.test(cur)
      ) {
        break;
      }
      paraLines.push(lines[i] ?? '');
      i += 1;
    }
    if (paraLines.length > 0) {
      blocks.push({ type: 'paragraph', text: paraLines.join('\n') });
    }
  }

  return blocks;
}

export function MarkdownRenderer({ content }: { readonly content: string }): React.ReactElement {
  const blocks = parseBlocks(content);
  return (
    <div className="md-root">
      {blocks.map((block, idx) => {
        switch (block.type) {
          case 'code':
            return <CodeBlockCard key={idx} lang={block.lang} code={block.code} />;
          case 'heading': {
            if (block.level === 1) return <h3 key={idx} className="md-h1">{renderInline(block.text)}</h3>;
            if (block.level === 2) return <h4 key={idx} className="md-h2">{renderInline(block.text)}</h4>;
            return <h5 key={idx} className="md-h3">{renderInline(block.text)}</h5>;
          }
          case 'quote':
            return (
              <blockquote key={idx} className="md-quote">
                {renderInline(block.text)}
              </blockquote>
            );
          case 'list':
            return block.ordered ? (
              <ol key={idx} className="md-list">
                {block.items.map((item, liIdx) => (
                  <li key={liIdx}>{renderInline(item)}</li>
                ))}
              </ol>
            ) : (
              <ul key={idx} className="md-list">
                {block.items.map((item, liIdx) => (
                  <li key={liIdx}>{renderInline(item)}</li>
                ))}
              </ul>
            );
          case 'paragraph':
            return (
              <p key={idx} className="md-p">
                {renderInline(block.text)}
              </p>
            );
        }
      })}
    </div>
  );
}
