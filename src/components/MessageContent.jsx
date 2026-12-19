import React, { useState } from 'react';
import hljs from 'highlight.js/lib/core';
import javascript from 'highlight.js/lib/languages/javascript';
import typescript from 'highlight.js/lib/languages/typescript';
import python from 'highlight.js/lib/languages/python';
import java from 'highlight.js/lib/languages/java';
import c from 'highlight.js/lib/languages/c';
import cpp from 'highlight.js/lib/languages/cpp';
import sql from 'highlight.js/lib/languages/sql';
import bash from 'highlight.js/lib/languages/bash';
import json from 'highlight.js/lib/languages/json';
import css from 'highlight.js/lib/languages/css';
import xml from 'highlight.js/lib/languages/xml';
import { Check, Copy } from 'lucide-react';

hljs.registerLanguage('javascript', javascript);
hljs.registerLanguage('js', javascript);
hljs.registerLanguage('typescript', typescript);
hljs.registerLanguage('ts', typescript);
hljs.registerLanguage('python', python);
hljs.registerLanguage('py', python);
hljs.registerLanguage('java', java);
hljs.registerLanguage('c', c);
hljs.registerLanguage('cpp', cpp);
hljs.registerLanguage('sql', sql);
hljs.registerLanguage('bash', bash);
hljs.registerLanguage('sh', bash);
hljs.registerLanguage('json', json);
hljs.registerLanguage('css', css);
hljs.registerLanguage('html', xml);
hljs.registerLanguage('xml', xml);

function renderHljsNode(node, keyPrefix) {
  if (typeof node === 'string') return node;
  if (!node || typeof node !== 'object') return null;
  const children = Array.isArray(node.children)
    ? node.children.map((child, idx) => renderHljsNode(child, `${keyPrefix}-${idx}`))
    : null;
  if (!node.scope) return <React.Fragment key={keyPrefix}>{children}</React.Fragment>;
  const className = node.scope
    .split(/\s+/)
    .map(part => `hljs-${part}`)
    .join(' ');
  return (
    <span key={keyPrefix} className={className}>
      {children}
    </span>
  );
}

function CodeBlock({ language, code }) {
  const [copied, setCopied] = useState(false);

  const highlighted = React.useMemo(() => {
    try {
      const lang = language && hljs.getLanguage(language) ? language : null;
      const result = lang
        ? hljs.highlight(code, { language: lang, ignoreIllegals: true })
        : hljs.highlightAuto(code);
      const emitterRoot = result._emitter?.rootNode;
      return {
        lang: result.language || language || 'code',
        nodes: emitterRoot ? renderHljsNode(emitterRoot, 'hljs') : code
      };
    } catch {
      return { lang: language || 'code', nodes: code };
    }
  }, [code, language]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {}
  };

  return (
    <div className="msg-code-block">
      <div className="msg-code-head">
        <span className="msg-code-lang">{highlighted.lang}</span>
        <button type="button" className="msg-code-copy" onClick={handleCopy}>
          {copied ? <Check className="icon-xs" aria-hidden="true" /> : <Copy className="icon-xs" aria-hidden="true" />}
          <span>{copied ? 'Copied' : 'Copy'}</span>
        </button>
      </div>
      <pre>
        <code className="hljs">{highlighted.nodes}</code>
      </pre>
    </div>
  );
}

function renderInlineText(text, memberNames, keyPrefix) {
  // Split inline code first: `...`
  const codeParts = text.split(/(`[^`\n]+`)/g);
  return codeParts.map((part, idx) => {
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code key={`${keyPrefix}-ic-${idx}`} className="msg-inline-code">
          {part.slice(1, -1)}
        </code>
      );
    }

    // Highlight URLs and @mentions inside non-code text
    const tokens = part.split(/(https?:\/\/[^\s<]+|@[A-Za-z0-9_.-]{1,32})/g);
    return tokens.map((tok, tIdx) => {
      if (!tok) return null;
      if (/^https?:\/\//.test(tok)) {
        return (
          <a
            key={`${keyPrefix}-u-${idx}-${tIdx}`}
            href={tok}
            target="_blank"
            rel="noopener noreferrer"
            className="msg-link"
          >
            {tok}
          </a>
        );
      }
      if (tok.startsWith('@') && tok.length > 1) {
        const nameLower = tok.slice(1).toLowerCase();
        const isKnownMember = memberNames.some(m => m.toLowerCase() === nameLower);
        return (
          <span
            key={`${keyPrefix}-m-${idx}-${tIdx}`}
            className={`msg-mention ${isKnownMember ? 'is-member' : ''}`}
          >
            {tok}
          </span>
        );
      }
      return <React.Fragment key={`${keyPrefix}-t-${idx}-${tIdx}`}>{tok}</React.Fragment>;
    });
  });
}

export default function MessageContent({ body, members = [] }) {
  if (!body) return null;

  const memberNames = React.useMemo(
    () => members.map(m => m.name).filter(Boolean),
    [members]
  );

  // Split fenced code blocks ```lang\n...\n```
  const blocks = [];
  const fenceRegex = /```([a-zA-Z0-9_+-]*)\r?\n([\s\S]*?)```/g;
  let lastIndex = 0;
  let match;
  while ((match = fenceRegex.exec(body)) !== null) {
    if (match.index > lastIndex) {
      blocks.push({ type: 'text', value: body.slice(lastIndex, match.index) });
    }
    blocks.push({ type: 'code', language: match[1].toLowerCase(), value: match[2].replace(/\n$/, '') });
    lastIndex = fenceRegex.lastIndex;
  }
  if (lastIndex < body.length) {
    blocks.push({ type: 'text', value: body.slice(lastIndex) });
  }

  return (
    <div className="msg-body-rich">
      {blocks.map((block, index) => {
        if (block.type === 'code') {
          return <CodeBlock key={`cb-${index}`} language={block.language} code={block.value} />;
        }
        const trimmed = block.value.replace(/^\n+|\n+$/g, '');
        if (!trimmed) return null;
        return (
          <p key={`txt-${index}`} className="msg-paragraph">
            {renderInlineText(trimmed, memberNames, `p-${index}`)}
          </p>
        );
      })}
    </div>
  );
}
