import { javascript } from '@codemirror/lang-javascript';
import { StreamLanguage, type StringStream } from '@codemirror/language';

export type LanguageSupportExtension =
  | ReturnType<typeof javascript>
  | ReturnType<typeof StreamLanguage.define>
  | readonly [];

function makeCLikeLanguage(
  keywords: readonly string[],
  options: { readonly hashComment?: boolean } = {},
): ReturnType<typeof StreamLanguage.define> {
  const kwSet = new Set(keywords);
  return StreamLanguage.define({
    token(stream: StringStream): string | null {
      if (stream.eatSpace()) return null;
      if (options.hashComment && stream.match('#')) {
        stream.skipToEnd();
        return 'comment';
      }
      if (!options.hashComment && stream.match('//')) {
        stream.skipToEnd();
        return 'comment';
      }
      if (stream.match(/^"(?:[^"\\]|\\.)*"/u) || stream.match(/^'(?:[^'\\]|\\.)*'/u) || stream.match(/^`[^`]*`/u)) {
        return 'string';
      }
      if (stream.match(/^-?\d+(?:\.\d+)?/u)) {
        return 'number';
      }
      if (stream.match(/^[A-Za-z_][A-Za-z0-9_]*/u)) {
        const word = stream.current();
        if (word === 'true' || word === 'false' || word === 'null' || word === 'None' || word === 'nil') {
          return 'atom';
        }
        return kwSet.has(word) ? 'keyword' : 'variableName';
      }
      stream.next();
      return null;
    },
  });
}

const jsonLanguage = StreamLanguage.define({
  token(stream: StringStream): string | null {
    if (stream.eatSpace()) return null;
    if (stream.match(/^"(?:[^"\\]|\\.)*"(?=\s*:)/u)) return 'propertyName';
    if (stream.match(/^"(?:[^"\\]|\\.)*"/u)) return 'string';
    if (stream.match(/^-?\d+(?:\.\d+)?/u)) return 'number';
    if (stream.match(/^(?:true|false|null)\b/u)) return 'atom';
    stream.next();
    return null;
  },
});

const markupLanguage = StreamLanguage.define({
  token(stream: StringStream): string | null {
    if (stream.eatSpace()) return null;
    if (stream.match(/^<!--[\s\S]*?-->/u)) return 'comment';
    if (stream.match(/^<\/?[A-Za-z0-9:_-]+/u) || stream.match(/^\/?>/u)) return 'typeName';
    if (stream.match(/^[A-Za-z0-9:_-]+(?=\s*=)/u)) return 'attributeName';
    if (stream.match(/^"(?:[^"\\]|\\.)*"/u) || stream.match(/^'(?:[^'\\]|\\.)*'/u)) return 'string';
    stream.next();
    return null;
  },
});

const markdownLanguage = StreamLanguage.define({
  token(stream: StringStream): string | null {
    if (stream.sol() && stream.match(/^#{1,6}\s.*/u)) return 'keyword';
    if (stream.match(/^`[^`]+`/u)) return 'string';
    if (stream.match(/^\*\*[^*]+\*\*/u)) return 'keyword';
    stream.next();
    return null;
  },
});

const pythonLang = makeCLikeLanguage(
  ['def', 'class', 'import', 'from', 'as', 'return', 'if', 'elif', 'else', 'for', 'while', 'try', 'except', 'finally', 'with', 'async', 'await', 'yield', 'pass', 'raise', 'in', 'not', 'and', 'or', 'is', 'lambda'],
  { hashComment: true },
);

const rustLang = makeCLikeLanguage([
  'fn', 'let', 'mut', 'const', 'pub', 'struct', 'enum', 'impl', 'trait', 'type', 'use', 'mod', 'match', 'if', 'else', 'for', 'while', 'loop', 'return', 'async', 'await', 'where', 'move', 'ref', 'unsafe', 'Self', 'self',
]);

const goLang = makeCLikeLanguage([
  'package', 'import', 'func', 'var', 'const', 'type', 'struct', 'interface', 'map', 'chan', 'go', 'defer', 'return', 'if', 'else', 'for', 'range', 'switch', 'case', 'default', 'select',
]);

const cssLang = makeCLikeLanguage([
  'display', 'flex', 'grid', 'position', 'color', 'background', 'border', 'margin', 'padding', 'width', 'height', 'font', 'gap', 'var', 'important',
]);

const shellYamlLang = makeCLikeLanguage(
  ['if', 'then', 'else', 'fi', 'for', 'do', 'done', 'case', 'esac', 'export', 'local', 'return', 'set', 'echo'],
  { hashComment: true },
);

export function getLanguageExtension(relativePath: string): LanguageSupportExtension {
  const lower = relativePath.toLowerCase();
  const ext = lower.includes('.') ? lower.slice(lower.lastIndexOf('.')) : '';
  switch (ext) {
    case '.ts':
    case '.mts':
    case '.cts':
      return javascript({ typescript: true });
    case '.tsx':
      return javascript({ typescript: true, jsx: true });
    case '.jsx':
      return javascript({ jsx: true });
    case '.js':
    case '.mjs':
    case '.cjs':
      return javascript();
    case '.json':
    case '.jsonc':
      return jsonLanguage;
    case '.py':
      return pythonLang;
    case '.rs':
      return rustLang;
    case '.go':
      return goLang;
    case '.css':
    case '.scss':
      return cssLang;
    case '.html':
    case '.htm':
    case '.xml':
    case '.svg':
      return markupLanguage;
    case '.md':
    case '.mdx':
      return markdownLanguage;
    case '.sh':
    case '.zsh':
    case '.bash':
    case '.yml':
    case '.yaml':
    case '.toml':
      return shellYamlLang;
    default:
      return [];
  }
}
