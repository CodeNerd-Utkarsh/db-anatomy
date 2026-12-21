import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  closeFile,
  fileStatus,
  listDatabases,
  loadDocument,
  loadRelational,
  runDocumentQuery,
  runQuery,
} from './api.js';
import CompareView from './components/CompareView.jsx';
import DatabaseDialog from './components/DatabaseDialog.jsx';
import LessonMode from './components/LessonMode.jsx';
import EditorPane from './components/EditorPane.jsx';
import OpenFileDialog from './components/OpenFileDialog.jsx';
import ResultsPane from './components/ResultsPane.jsx';
import RightPanel from './components/RightPanel.jsx';
import ShortcutSheet from './components/ShortcutSheet.jsx';
import Shell from './components/Shell.jsx';
import Sidebar from './components/Sidebar.jsx';
import TopBar from './components/TopBar.jsx';
import { usePersistentState } from './hooks/usePersistentState.js';
import { useShortcuts } from './hooks/useShortcuts.js';
import { usePlayer, usePrefersReducedMotion } from './hooks/usePlayer.js';
import { refsOf, rowStates, sourceAt } from './trace/steps.js';
import { shapeOf } from '../../engine/document/shape.js';

const HISTORY_SIZE = 30; // queries kept per database
const WATCH_MS = 2000; // how often to ask whether the open database changed on disk

/** @typedef {'relational' | 'document'} Model */

export default function App() {
  // 'checking' → 'ok' | 'down': can the browser reach the Hono server?
  const [apiStatus, setApiStatus] = useState(/** @type {'checking' | 'ok' | 'down'} */ ('checking'));
  // index.html already set data-theme before React started; begin from that.
  const [theme, setTheme] = usePersistentState(
    'theme',
    /** @type {'light' | 'dark'} */ (document.documentElement.dataset.theme ?? 'light'),
  );

  const [databases, setDatabases] = useState(null); // list from the server; null while loading
  const [selected, setSelected] = useState(/** @type {{ model: Model, name: string } | null} */ (null));
  const [db, setDb] = useState(/** @type {any} */ (null)); // the open workbook or document folder
  const [selectedItem, setSelectedItem] = useState(/** @type {string | null} */ (null)); // table or collection

  // One editor text per model, so switching between SQL and document queries keeps both.
  const [sql, setSql] = usePersistentState('editor.sql', '');
  const [docQuery, setDocQuery] = usePersistentState('editor.document', '');
  const [running, setRunning] = useState(false);
  const [results, setResults] = useState(null); // results of the last run
  const [error, setError] = useState(null); // error from the last run
  const [changes, setChanges] = useState([]); // rows or documents the last run wrote, to highlight
  // Queries run, per database ("relational:library"), newest first.
  const [history, setHistory] = usePersistentState(
    'editor.history',
    /** @type {Record<string, string[]>} */ ({}),
  );

  const [openingFile, setOpeningFile] = useState(false); // the Open file dialog
  const [mode, setMode] = usePersistentState(
    'mode',
    /** @type {'explore' | 'learn' | 'compare'} */ ('explore'),
  );
  // The relational transaction (FR-TXN-1): open, or the one the last run ended.
  const [transaction, setTransaction] = useState(/** @type {any} */ (null));
  // The open database changed on disk (saved in Excel or an editor): which one, and the
  // version we had. Shown only while that is still the version loaded.
  const [outside, setOutside] = useState(/** @type {{ key: string, known: number } | null} */ (null));

  const model = selected?.model ?? null;
  const text = model === 'document' ? docQuery : sql;
  const setText = model === 'document' ? setDocQuery : setSql;

  const connect = useCallback(() => {
    listDatabases()
      .then((list) => {
        setDatabases(list);
        setApiStatus('ok');
      })
      .catch(() => setApiStatus('down'));
  }, []);
  useEffect(connect, [connect]);

  // Whenever the theme changes, update <html data-theme>; tokens.css does the rest.
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  // Presentation mode (FR-UI-4): bigger type and no sidebar or status, for a projector.
  // <html data-presentation> scales the rem-based type tokens; shell.css hides the chrome.
  const [presenting, setPresenting] = usePersistentState('presentation', false);
  useEffect(() => {
    document.documentElement.toggleAttribute('data-presentation', presenting);
  }, [presenting]);
  const [helpOpen, setHelpOpen] = useState(false);

  const load = (m, name) => (m === 'document' ? loadDocument(name) : loadRelational(name));

  const openDatabase = useCallback(async (m, name) => {
    setSelected({ model: m, name });
    setSelectedItem(null);
    setResults(null);
    setError(null);
    setChanges([]);
    setDb(null);
    setTransaction(null);
    const loaded = await load(m, name);
    setDb(loaded);
    setTransaction(loaded.transaction ?? null); // one left open earlier (before a page reload)
  }, []);

  const historyKey = selected ? `${selected.model}:${selected.name}` : null;

  // FR-STO-5: while a database is open, ask now and then whether its files changed on disk.
  const knownVersion = db?.version ?? null;
  useEffect(() => {
    if (!selected || knownVersion === null || running) return;
    const key = `${selected.model}:${selected.name}`;
    const timer = setInterval(() => {
      if (document.hidden) return;
      fileStatus(selected.model, selected.name, knownVersion)
        .then((status) => status.changed && setOutside({ key, known: knownVersion }))
        .catch(() => {}); // gone or unreadable: the next load says why
    }, WATCH_MS);
    return () => clearInterval(timer);
  }, [selected, knownVersion, running]);
  const changedOnDisk = outside !== null && outside.key === historyKey && outside.known === knownVersion;

  async function reload() {
    setResults(null);
    setError(null);
    setChanges([]);
    setDb(await load(selected.model, selected.name));
  }

  async function opened({ opened: file, databases: list }) {
    setOpeningFile(false);
    setDatabases(list);
    await openDatabase(file.model, file.name);
  }

  function clearSelection() {
    setSelected(null);
    setDb(null);
    setResults(null);
    setError(null);
    setChanges([]);
    setTransaction(null);
  }

  async function closeOwnFile(m, name) {
    const { databases: list } = await closeFile(m, name);
    setDatabases(list);
    if (selected?.model === m && selected.name === name) clearSelection();
  }

  // FR-STO-2, FR-STO-6: the New, Rename, Delete and Reset dialog, and what follows it.
  const [managing, setManaging] = useState(
    /** @type {{ action: 'create' | 'rename' | 'delete' | 'reset', database: any } | null} */ (null),
  );
  async function managed({ databases: list, select }) {
    setManaging(null);
    setDatabases(list);
    if (select) await openDatabase(select.model, select.name);
    else clearSelection();
  }

  const run = () => runText(text);

  /** Run SQL or a document query; `query` may come from the editor or a button (COMMIT). */
  async function runText(source) {
    const query = source.trim();
    setHistory({
      ...history,
      [historyKey]: [query, ...(history[historyKey] ?? []).filter((q) => q !== query)].slice(0, HISTORY_SIZE),
    });
    setRunning(true);
    setError(null);
    try {
      const response =
        model === 'document'
          ? await runDocumentQuery(selected.name, query)
          : await runQuery(selected.name, query);
      setResults(response.results);
      setTransaction(response.transaction ?? null);
      const written = response.results.flatMap((r) => r.changes ?? []);
      setChanges(written);
      const fresh = await load(model, selected.name); // re-read the saved files
      setDb(fresh);
      // Show the table or collection just written to, if any.
      const touched = written.find((c) => c.kind !== 'delete') ?? written[0];
      const where = touched?.table ?? touched?.collection;
      if (where) setSelectedItem(where);
    } catch (e) {
      setResults(null);
      setError(e.details?.message ? e.details : { message: e.message });
      setTransaction(e.body?.transaction ?? null);
      setChanges(e.details?.completed ?? []);
      // A failed multi-document write may still have saved its first documents: reload to show them.
      if (e.details?.completed?.length) setDb(await load(model, selected.name));
    } finally {
      setRunning(false);
    }
  }

  // Tables or collections of the open database, with their sizes, for the Explorer.
  const items = useMemo(() => {
    if (!db) return null;
    if (model === 'document')
      return Object.entries(db.collections).map(([name, docs]) => ({
        name,
        count: /** @type {any[]} */ (docs).length,
      }));
    return db.tables.map((t) => ({ name: t.name, count: t.rows.length }));
  }, [db, model]);

  // What the results pane shows when no query result is on screen.
  const view = useMemo(() => {
    if (!db) return null;
    // The database itself: its relationship diagram.
    if (!selectedItem)
      return { kind: /** @type {const} */ ('diagram'), model, db, name: selected?.name ?? '' };
    if (model === 'document') {
      const documents = db.collections[selectedItem];
      if (!documents) return null;
      const ids = new Set(
        changes.filter((c) => c.collection === selectedItem && c.after).map((c) => c.after._id),
      );
      return { kind: /** @type {const} */ ('collection'), name: selectedItem, documents, highlight: ids };
    }
    const table = db.tables.find((t) => t.name === selectedItem);
    if (!table) return null;
    // Rows written by the last run, found again in the reloaded table by their primary key.
    const pk = table.columns.filter((c) => c.pk).map((c) => c.name);
    const keyOf = (row) => JSON.stringify(pk.length ? pk.map((k) => row[k]) : row);
    const written = new Set(
      changes.filter((c) => c.table === table.name && c.after).map((c) => keyOf(c.after)),
    );
    const highlight = new Set(table.rows.flatMap((row, i) => (written.has(keyOf(row)) ? [i] : [])));
    return { kind: /** @type {const} */ ('table'), table, highlight };
  }, [db, model, selectedItem, changes, selected]);

  // What autocomplete knows: tables and columns, or collections and their field paths
  // (from the inferred shape; items[].qty is written items.qty in a query).
  const schema = useMemo(() => {
    if (!db) return null;
    if (model === 'relational') return { tables: db.tables };
    const collections = {};
    for (const [name, docs] of Object.entries(db.collections)) {
      collections[name] = [
        ...new Set(shapeOf(/** @type {any[]} */ (docs)).fields.map((f) => f.path.replaceAll('[]', ''))),
      ];
    }
    return { collections };
  }, [db, model]);

  const withPlan = results?.findLast((r) => r.plan) ?? null;

  // The step player: one position in the last query's trace, shown in the plan tree (active node)
  // and in the source table or collection (each row's state so far, the current row in view).
  const trace = withPlan?.trace ?? null;
  const player = usePlayer(trace?.steps.length ?? 0, trace);
  const reducedMotion = usePrefersReducedMotion();
  const step = trace && player.index >= 0 ? trace.steps[player.index] : null;
  const source = useMemo(() => {
    if (!trace || !db || player.index < 0) return null;
    const name = sourceAt(trace.steps, player.index);
    const states = rowStates(trace.steps, player.index).get(name) ?? new Map();
    const current = refsOf(trace.steps[player.index]).find(
      (r) => ('table' in r ? r.table : r.collection) === name,
    );
    if (model === 'relational') {
      const table = db.tables.find((t) => t.name === name);
      if (!table) return null;
      const marks = new Map(
        [...states.values()].map(({ ref, state }) => [/** @type {any} */ (ref).row, `row-${state}`]),
      );
      return {
        kind: /** @type {const} */ ('table'),
        name,
        table,
        marks,
        focus: current ? /** @type {any} */ (current).row : null,
      };
    }
    const documents = db.collections[name];
    if (!documents) return null;
    const marks = new Map(
      [...states.values()].map(({ ref, state }) => [/** @type {any} */ (ref).id, `row-${state}`]),
    );
    return {
      kind: /** @type {const} */ ('collection'),
      name,
      documents,
      marks,
      focus: current ? /** @type {any} */ (current).id : undefined,
    };
  }, [trace, db, model, player.index]);
  const toggleTheme = () => setTheme(theme === 'dark' ? 'light' : 'dark');

  // The shortcuts that work in every mode (FR-UI-5); RightPanel handles its tabs and the player.
  useShortcuts({
    help: () => setHelpOpen(true),
    theme: toggleTheme,
    present: () => setPresenting(!presenting),
    exit: presenting ? () => setPresenting(false) : null,
    'mode-explore': () => setMode('explore'),
    'mode-learn': () => setMode('learn'),
    'mode-compare': () => setMode('compare'),
    'focus-editor': () =>
      /** @type {HTMLElement | null} */ (document.querySelector('.editor-input'))?.focus(),
  });

  const topBar = (
    <>
      <TopBar
        apiStatus={apiStatus}
        theme={theme}
        onToggleTheme={toggleTheme}
        mode={mode}
        onMode={setMode}
        presenting={presenting}
        onPresent={() => setPresenting(!presenting)}
        onHelp={() => setHelpOpen(true)}
      />
      {helpOpen && <ShortcutSheet onClose={() => setHelpOpen(false)} />}
    </>
  );

  if (mode === 'learn') return <LessonMode topBar={topBar} />;

  // Compare mode (FR-CMP-2) takes the whole window below the top bar.
  if (mode === 'compare')
    return (
      <div className="shell shell-compare">
        {topBar}
        <CompareView />
      </div>
    );

  return (
    <>
      {openingFile && <OpenFileDialog onOpen={opened} onClose={() => setOpeningFile(false)} />}
      {managing && (
        <DatabaseDialog
          action={managing.action}
          database={managing.database}
          onDone={managed}
          onClose={() => setManaging(null)}
        />
      )}
      <Shell
        topBar={topBar}
        sidebar={
          <Sidebar
            databases={databases}
            offline={apiStatus === 'down' && databases === null}
            onRetry={() => {
              setApiStatus('checking');
              connect();
            }}
            selected={selected}
            items={items}
            selectedItem={selectedItem}
            onSelectDb={openDatabase}
            onOpenFile={() => setOpeningFile(true)}
            onCloseFile={closeOwnFile}
            onManage={(action, database = null) => setManaging({ action, database })}
            onSelectItem={(name) => {
              setSelectedItem(name);
              setResults(null); // show the table or collection itself
              setChanges([]);
            }}
          />
        }
        editor={
          <EditorPane
            sql={text}
            onChange={setText}
            onRun={run}
            canRun={Boolean(selected) && !running && text.trim() !== ''}
            running={running}
            database={selected?.name ?? null}
            model={model}
            schema={schema}
            history={(historyKey && history[historyKey]) || []}
          />
        }
        results={
          <ResultsPane
            onOpenItem={(name) => {
              setSelectedItem(name);
              setResults(null);
              setChanges([]);
            }}
            results={results}
            error={error}
            view={view}
            source={source}
            database={selected?.name ?? null}
            changedOnDisk={changedOnDisk}
            transaction={transaction}
            model={model}
            onRunSql={runText}
            onReload={reload}
          />
        }
        panel={
          <RightPanel
            key={withPlan ? 'plan' : transaction ? `txn-${transaction.status}` : 'none'}
            plan={withPlan?.plan ?? null}
            nodeStats={withPlan?.stats?.nodes}
            activeNode={step?.node ?? null}
            trace={trace}
            player={player}
            reducedMotion={reducedMotion}
            model={model}
            database={selected?.name ?? null}
            result={withPlan}
            transaction={transaction}
            onRunSql={runText}
            running={running}
          />
        }
      />
    </>
  );
}
