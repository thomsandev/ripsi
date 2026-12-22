import { useEffect, useMemo, type ReactNode } from 'react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

// The GitBook sources in /docs are bundled into this lazily loaded page.
const RAW = import.meta.glob('../../../../docs/{user-guide,developers}/**/*.md', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

type BookId = 'user-guide' | 'developers';

const BOOKS: { id: BookId; label: string }[] = [
  { id: 'user-guide', label: 'User guide' },
  { id: 'developers', label: 'Developers' },
];

// Map "user-guide/how-to/swap.md" -> markdown source.
const FILES: Record<string, string> = Object.fromEntries(
  Object.entries(RAW).map(([k, v]) => [k.replace(/^.*\/docs\//, ''), v]),
);

/** "user-guide/how-to/swap.md" -> "/docs/user-guide/how-to/swap"; README maps to the book root. */
function fileToRoute(file: string): string {
  const clean = file.replace(/\.md$/, '').replace(/(^|\/)README$/, '');
  return `/docs/${clean}`.replace(/\/$/, '');
}

function routeToFile(pathname: string): string {
  const rest = pathname.replace(/^\/docs\/?/, '').replace(/\/$/, '');
  if (!rest) return 'user-guide/README.md';
  if (FILES[`${rest}.md`]) return `${rest}.md`;
  return `${rest}/README.md`;
}

/** Resolve a relative link inside `fromFile` to a docs file path. */
function resolveRelative(fromFile: string, href: string): string {
  const parts = fromFile.split('/').slice(0, -1);
  for (const seg of href.split('/')) {
    if (seg === '..') parts.pop();
    else if (seg !== '.' && seg !== '') parts.push(seg);
  }
  return parts.join('/');
}

type NavItem = { kind: 'section'; title: string } | { kind: 'link'; title: string; file: string };

function parseSummary(book: BookId): NavItem[] {
  const src = FILES[`${book}/SUMMARY.md`] ?? '';
  const items: NavItem[] = [];
  for (const line of src.split('\n')) {
    const section = line.match(/^##\s+(.+)/);
    if (section) {
      items.push({ kind: 'section', title: section[1].trim() });
      continue;
    }
    const link = line.match(/^\s*\*\s+\[(.+?)\]\((.+?)\)/);
    if (link) items.push({ kind: 'link', title: link[1], file: `${book}/${link[2]}` });
  }
  return items;
}

const HINT_STYLES: Record<string, string> = {
  info: 'border-[var(--brand-line)] bg-[var(--brand-wash)]',
  warning: 'border-amber-500/40 bg-amber-500/10',
  danger: 'border-red-500/40 bg-red-500/10',
  success: 'border-[var(--brand-line)] bg-[var(--brand-wash)]',
};

/** Split GitBook `{% hint %}` blocks out so each renders as a callout. */
function splitHints(src: string): { style: string | null; body: string }[] {
  const out: { style: string | null; body: string }[] = [];
  const re = /\{%\s*hint\s+style="(\w+)"\s*%\}([\s\S]*?)\{%\s*endhint\s*%\}/g;
  let last = 0;
  for (let m = re.exec(src); m; m = re.exec(src)) {
    if (m.index > last) out.push({ style: null, body: src.slice(last, m.index) });
    out.push({ style: m[1], body: m[2].trim() });
    last = re.lastIndex;
  }
  if (last < src.length) out.push({ style: null, body: src.slice(last) });
  return out;
}

function DocMarkdown({ file, children }: { file: string; children: string }) {
  const components: Components = {
    a({ href = '', children: kids }) {
      if (/^https?:/.test(href)) {
        return (
          <a href={href} target="_blank" rel="noreferrer" className="text-[var(--brand)] hover:underline">
            {kids}
          </a>
        );
      }
      const [path, hash] = href.split('#');
      const target = path ? fileToRoute(resolveRelative(file, path)) : '';
      return (
        <Link to={`${target}${hash ? `#${hash}` : ''}`} className="text-[var(--brand)] hover:underline">
          {kids}
        </Link>
      );
    },
    h1: ({ children: c }) => <h1 className="text-2xl font-extrabold tracking-tight text-[var(--text-1)] mb-4">{c}</h1>,
    h2: ({ children: c }) => (
      <h2 className="text-lg font-bold text-[var(--text-1)] mt-8 mb-3 pb-1 border-b border-[var(--line)]">{c}</h2>
    ),
    h3: ({ children: c }) => <h3 className="text-base font-bold text-[var(--text-1)] mt-6 mb-2">{c}</h3>,
    p: ({ children: c }) => <p className="my-3 leading-relaxed text-[var(--text-2)]">{c}</p>,
    ul: ({ children: c }) => <ul className="my-3 ml-5 list-disc space-y-1 text-[var(--text-2)]">{c}</ul>,
    ol: ({ children: c }) => <ol className="my-3 ml-5 list-decimal space-y-1 text-[var(--text-2)]">{c}</ol>,
    strong: ({ children: c }) => <strong className="font-semibold text-[var(--text-1)]">{c}</strong>,
    blockquote: ({ children: c }) => (
      <blockquote className="my-3 border-l-2 border-[var(--line-strong)] pl-3 text-[var(--text-3)]">{c}</blockquote>
    ),
    code: ({ className, children: c }) =>
      className ? (
        <code className={className}>{c}</code>
      ) : (
        <code className="rounded bg-[var(--ink-3)] px-1 py-0.5 font-mono text-[0.85em] text-[var(--text-1)]">{c}</code>
      ),
    pre: ({ children: c }) => (
      <pre className="my-4 overflow-x-auto rounded border border-[var(--line)] bg-[var(--ink-1)] p-3 font-mono text-xs text-[var(--text-1)]">
        {c}
      </pre>
    ),
    table: ({ children: c }) => (
      <div className="my-4 overflow-x-auto">
        <table className="w-full border-collapse text-xs">{c}</table>
      </div>
    ),
    th: ({ children: c }) => (
      <th className="border-b border-[var(--line-strong)] px-2 py-1.5 text-left font-semibold text-[var(--text-1)]">{c}</th>
    ),
    td: ({ children: c }) => <td className="border-b border-[var(--line)] px-2 py-1.5 align-top text-[var(--text-2)]">{c}</td>,
  };

  return (
    <>
      {splitHints(children).map((part, i) =>
        part.style ? (
          <div key={i} className={`my-4 rounded border px-3 py-1 ${HINT_STYLES[part.style] ?? HINT_STYLES.info}`}>
            <Markdown remarkPlugins={[remarkGfm]} components={components}>
              {part.body}
            </Markdown>
          </div>
        ) : (
          <Markdown key={i} remarkPlugins={[remarkGfm]} components={components}>
            {part.body}
          </Markdown>
        ),
      )}
    </>
  );
}

function SideNav({ book, current }: { book: BookId; current: string }) {
  const items = useMemo(() => parseSummary(book), [book]);
  const nodes: ReactNode[] = items.map((item, i) =>
    item.kind === 'section' ? (
      <div key={i} className="mt-4 mb-1 px-2 text-[10px] font-bold uppercase tracking-widest text-[var(--text-3)]">
        {item.title}
      </div>
    ) : (
      <Link
        key={i}
        to={fileToRoute(item.file)}
        className={`block rounded px-2 py-1 text-xs leading-snug ${
          item.file === current
            ? 'bg-[var(--brand-wash)] text-[var(--brand)] font-semibold'
            : 'text-[var(--text-2)] hover:text-[var(--text-1)] hover:bg-[var(--ink-3)]'
        }`}
      >
        {item.title}
      </Link>
    ),
  );
  return <nav>{nodes}</nav>;
}

export function DocsPage() {
  const { pathname, hash } = useLocation();
  const file = routeToFile(pathname);
  const book: BookId = file.startsWith('developers/') ? 'developers' : 'user-guide';
  const source = FILES[file];

  useEffect(() => {
    if (hash) document.getElementById(hash.slice(1))?.scrollIntoView();
    else window.scrollTo(0, 0);
  }, [file, hash]);

  return (
    <div className="mx-auto max-w-[1200px] px-4 py-4">
      <div className="mb-4 flex flex-wrap items-center gap-2 border-b border-[var(--line)] pb-3">
        <h1 className="mr-4 text-lg font-extrabold tracking-tight text-[var(--text-1)]">Ripsi Docs</h1>
        {BOOKS.map((b) => (
          <NavLink
            key={b.id}
            to={`/docs/${b.id}`}
            className={`rounded px-3 py-1 text-xs font-semibold ${
              book === b.id
                ? 'bg-[var(--brand)] text-[var(--on-brand)]'
                : 'border border-[var(--line-strong)] text-[var(--text-2)] hover:text-[var(--text-1)]'
            }`}
          >
            {b.label}
          </NavLink>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-6 md:grid-cols-[220px_1fr]">
        <aside className="md:sticky md:top-4 md:self-start md:max-h-[calc(100vh-2rem)] md:overflow-y-auto">
          <SideNav book={book} current={file} />
        </aside>
        <article className="surface-card min-w-0 p-5 text-sm">
          {source ? (
            <DocMarkdown file={file}>{source}</DocMarkdown>
          ) : (
            <p className="text-[var(--text-2)]">
              Page not found. <Link to="/docs" className="text-[var(--brand)]">Go to the docs home.</Link>
            </p>
          )}
        </article>
      </div>
    </div>
  );
}
