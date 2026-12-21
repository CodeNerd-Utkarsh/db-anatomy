import { useMemo } from 'react';
import { parseMarkdown } from '../lessons/markdown.js';

/** Lesson text: the Markdown subset of lessons/markdown.js, rendered as React elements. */
export default function Markdown({ source }) {
  const blocks = useMemo(() => parseMarkdown(source ?? ''), [source]);
  return (
    <div className="markdown">
      {blocks.map((b, i) => {
        if (b.type === 'heading') {
          const Tag = /** @type {'h3' | 'h4' | 'h5'} */ (`h${b.level + 2}`);
          return (
            <Tag key={i}>
              <Inline parts={b.inline} />
            </Tag>
          );
        }
        if (b.type === 'code')
          return (
            <pre key={i} className="markdown-code">
              <code>{b.text}</code>
            </pre>
          );
        if (b.type === 'list') {
          const List = b.ordered ? 'ol' : 'ul';
          return (
            <List key={i}>
              {b.items.map((item, j) => (
                <li key={j}>
                  <Inline parts={item} />
                </li>
              ))}
            </List>
          );
        }
        if (b.type === 'quote')
          return (
            <blockquote key={i}>
              <Inline parts={b.inline} />
            </blockquote>
          );
        return (
          <p key={i}>
            <Inline parts={b.inline} />
          </p>
        );
      })}
    </div>
  );
}

function Inline({ parts }) {
  return parts.map((p, i) => {
    if (p.type === 'code') return <code key={i}>{p.text}</code>;
    if (p.type === 'strong') return <strong key={i}>{p.text}</strong>;
    if (p.type === 'em') return <em key={i}>{p.text}</em>;
    if (p.type === 'link')
      return (
        <a key={i} href={p.href} target="_blank" rel="noreferrer">
          {p.text}
        </a>
      );
    return <span key={i}>{p.text}</span>;
  });
}
