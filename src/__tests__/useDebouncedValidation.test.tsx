// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useDebouncedValidation } from '../components/useDebouncedValidation.js';
import type { CedarEditorDiagnostic } from '../types.js';

const diagnostic: CedarEditorDiagnostic = {
  message: 'unexpected token',
  severity: 'error',
  startLineNumber: 1,
  startColumn: 1,
  endLineNumber: 1,
  endColumn: 2,
};

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

afterEach(cleanup);

describe('useDebouncedValidation', () => {
  it('resolves a superseded request with null and applies only the latest result', async () => {
    let resolveLatest!: (diagnostics: CedarEditorDiagnostic[]) => void;
    const validate = vi.fn(
      (_content: string) =>
        new Promise<CedarEditorDiagnostic[]>((resolve) => {
          resolveLatest = resolve;
        }),
    );
    const { result } = renderHook(() => useDebouncedValidation(validate, 10));

    const first = result.current('one');
    await wait(25);
    expect(validate).toHaveBeenCalledWith('one');

    const second = result.current('two');
    await expect(first).resolves.toBeNull();
    await wait(25);
    expect(validate).toHaveBeenLastCalledWith('two');

    resolveLatest([diagnostic]);
    await expect(second).resolves.toEqual([diagnostic]);
  });

  it('resolves a pending request with null and cancels the timer on unmount', async () => {
    const validate = vi.fn(async (_content: string) => [diagnostic]);
    const { result, unmount } = renderHook(() => useDebouncedValidation(validate, 20));

    const pending = result.current('value');
    unmount();
    await expect(pending).resolves.toBeNull();
    await wait(35);
    expect(validate).not.toHaveBeenCalled();
  });

  it('fails open with an empty diagnostics list when validation rejects', async () => {
    const validate = vi.fn(async (_content: string) => {
      throw new Error('validation failed');
    });
    const { result } = renderHook(() => useDebouncedValidation(validate, 1));

    await expect(result.current('value')).resolves.toEqual([]);
  });
});
