import { useCallback, useEffect, useMemo, useState } from 'react';
import { listDatabases, loadRelational, runQuery } from './api.js';
import EditorPane from './components/EditorPane.jsx';
import ResultsPane from './components/ResultsPane.jsx';
import RightPanel from './components/RightPanel.jsx';
import Shell from './components/Shell.jsx';
import Sidebar from './components/Sidebar.jsx';
import TopBar from './components/TopBar.jsx';
import { usePersistentState } from './hooks/usePersistentState.js';

/** @typedef {import('../../engine/types.js').RelationalDatabase} RelationalDatabase */

export default function App() {
  // 'checking' → 'ok' | 'down': can the browser reach the Hono server?
  const [apiStatus, setApiStatus] = useState(/** @type {'checking' | 'ok' | 'down'} */ ('checking'));
  // index.html already set data-theme before React started; begin from that.
  const [theme, setTheme] = usePersistentState(
    'theme',
    /** @type {'light' | 'dark'} */ (document.documentElement.dataset.theme),
  );

  const [databases, setDatabases] = useState(null); // list from the server; null while loading
  const [selectedDb, setSelectedDb] = useState(/** @type {string | null} */ (null));
  const [db, setDb] = useState(/** @type {RelationalDatabase | null} */ (null)); // the open workbook
  const [selectedTable, setSelectedTable] = useState(/** @type {string | null} */ (null));

  const [sql, setSql] = usePersistentState('editor.sql', '');
  const [running, setRunning] = useState(false);
  const [results, setResults] = useState(null); // messages from the last run
  const [error, setError] = useState(null); // error from the last run
  const [changes, setChanges] = useState([]); // rows the last run wrote, to highlight

  useEffect(() => {
    listDatabases()
      .then((list) => {
        setDatabases(list);
        setApiStatus('ok');
      })
      .catch(() => setApiStatus('down'));
  }, []);

  // Whenever the theme changes, update <html data-theme>; tokens.css does the rest.
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  const openDatabase = useCallback(async (name) => {
    setSelectedDb(name);
    setSelectedTable(null);
    setResults(null);
    setError(null);
    setChanges([]);
    setDb(await loadRelational(name));
  }, []);

  async function run() {
    setRunning(true);
    setError(null);
    try {
      const response = await runQuery(selectedDb, sql);
      setResults(response.results);
      const written = response.results.flatMap((r) => r.changes ?? []);
      setChanges(written);
      const fresh = await loadRelational(selectedDb); // re-read the saved workbook
      setDb(fresh);
      // Show the table that was just written to, if any.
      const touched = written.find((c) => c.kind !== 'delete')?.table ?? written[0]?.table;
      if (touched) setSelectedTable(touched);
      else if (selectedTable && !fresh.tables.some((t) => t.name === selectedTable)) setSelectedTable(null);
    } catch (e) {
      setResults(null);
      setChanges([]);
      setError(e.details?.message ? e.details : { message: e.message });
    } finally {
      setRunning(false);
    }
  }

  const table = db?.tables.find((t) => t.name === selectedTable) ?? null;
  const lastSelect = results?.findLast((r) => r.plan) ?? null;

  // Rows written by the last run, found again in the reloaded table by their primary key.
  const highlight = useMemo(() => {
    if (!table) return new Set();
    const pk = table.columns.filter((c) => c.pk).map((c) => c.name);
    const keyOf = (row) => JSON.stringify(pk.length ? pk.map((k) => row[k]) : row);
    const written = new Set(
      changes.filter((c) => c.table === table.name && c.after).map((c) => keyOf(c.after)),
    );
    return new Set(table.rows.flatMap((row, i) => (written.has(keyOf(row)) ? [i] : [])));
  }, [table, changes]);

  const toggleTheme = () => setTheme(theme === 'dark' ? 'light' : 'dark');

  return (
    <Shell
      topBar={<TopBar apiStatus={apiStatus} theme={theme} onToggleTheme={toggleTheme} />}
      sidebar={
        <Sidebar
          databases={databases}
          selectedDb={selectedDb}
          db={db}
          selectedTable={selectedTable}
          onSelectDb={openDatabase}
          onSelectTable={(name) => {
            setSelectedTable(name);
            setChanges([]);
          }}
        />
      }
      editor={
        <EditorPane
          sql={sql}
          onChange={setSql}
          onRun={run}
          canRun={Boolean(selectedDb) && !running && sql.trim() !== ''}
          running={running}
          database={selectedDb}
        />
      }
      results={
        <ResultsPane
          results={results}
          error={error}
          table={table}
          highlight={highlight}
          database={selectedDb}
        />
      }
      panel={
        <RightPanel
          key={lastSelect ? 'plan' : 'none'}
          plan={lastSelect?.plan ?? null}
          nodeStats={lastSelect?.stats?.nodes}
        />
      }
    />
  );
}
