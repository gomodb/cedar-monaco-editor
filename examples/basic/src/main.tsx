import { CedarProvider } from '@gomodb/cedar-monaco-editor/react';
import React from 'react';
import ReactDOM from 'react-dom/client';

import { App } from './App';
import { CedarWorker, monaco } from './monaco';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <CedarProvider monaco={monaco} workerFactory={() => new CedarWorker()}>
      <App />
    </CedarProvider>
  </React.StrictMode>,
);
