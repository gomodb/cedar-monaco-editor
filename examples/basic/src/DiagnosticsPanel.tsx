import type { CedarEditorDiagnostic } from '@gomodb/cedar-monaco-editor/react';

export function DiagnosticsPanel({ diagnostics }: { diagnostics: CedarEditorDiagnostic[] }) {
  if (diagnostics.length === 0) {
    return <div className="diagnostics">No issues found.</div>;
  }
  return (
    <div className="diagnostics">
      {diagnostics.map((d) => (
        <div
          key={`${d.startLineNumber}:${d.startColumn}:${d.endLineNumber}:${d.endColumn}:${d.message}`}
          className={d.severity}
        >
          [{d.startLineNumber}:{d.startColumn}] {d.severity}: {d.message}
        </div>
      ))}
    </div>
  );
}
