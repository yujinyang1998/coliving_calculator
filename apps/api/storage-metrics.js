import { ApiError } from './errors.js';

/** Request-local D1 accounting. First/all/batch share one counter across D1
 * sessions. Only aggregate costs leave this wrapper; SQL and bindings never do. */
export function measuredD1(binding, { statementLimit = 40, timing } = {}) {
  const rawStatements = new WeakMap();
  const metrics = { statements: 0, rowsRead: 0, rowsWritten: 0, metadataComplete: true };
  const count = number => {
    if (metrics.statements + number > statementLimit) throw new ApiError('This operation exceeds the shared-storage query budget. Keep your draft and contact the owner.', 503, 'QUERY_BUDGET');
    metrics.statements += number;
  };
  const record = result => {
    const meta = result?.meta;
    if (!Number.isSafeInteger(meta?.rows_read) || !Number.isSafeInteger(meta?.rows_written)) metrics.metadataComplete = false;
    else { metrics.rowsRead += meta.rows_read; metrics.rowsWritten += meta.rows_written; }
    return result;
  };
  const timed = operation => timing ? timing.measure('d1', operation) : operation();
  function statement(raw) {
    const wrapped = {
      bind(...values) { return statement(raw.bind(...values)); },
      async all() { count(1); try { return record(await timed(() => raw.all())); } catch (error) { metrics.metadataComplete = false; throw error; } },
      async first(column) { const result = await wrapped.all(), row = result.results?.[0] ?? null; return column === undefined || row === null ? row : row[column]; },
      async run() { count(1); try { return record(await timed(() => raw.run())); } catch (error) { metrics.metadataComplete = false; throw error; } },
      async raw(options) { const result = await wrapped.all(), rows = result.results || []; return options?.columnNames && rows.length ? [Object.keys(rows[0]), ...rows.map(Object.values)] : rows.map(Object.values); },
    };
    rawStatements.set(wrapped, raw); return wrapped;
  }
  function database(raw) {
    return { prepare(sql) { return statement(raw.prepare(sql)); },
      withSession(constraint) { return database(raw.withSession ? raw.withSession(constraint) : raw); },
      async batch(statements) {
        count(statements.length);
        try { const results = await timed(() => raw.batch(statements.map(row => rawStatements.get(row) || row))); results.forEach(record); return results; }
        catch (error) { metrics.metadataComplete = false; throw error; }
      },
    };
  }
  return { db: database(binding), metrics };
}
