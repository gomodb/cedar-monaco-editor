import path from 'node:path';

import type { NextConfig } from 'next';

const workspaceRoot = path.resolve(import.meta.dirname, '../../..');

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // The fixture lives in a pnpm workspace: point Next/Turbopack at the repo
  // root so the local package and its peer dependencies resolve consistently.
  outputFileTracingRoot: workspaceRoot,
  turbopack: { root: workspaceRoot },
};

export default nextConfig;
