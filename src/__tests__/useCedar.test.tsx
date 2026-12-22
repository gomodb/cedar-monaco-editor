// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook, waitFor } from '@testing-library/react';

const cedarMocks = vi.hoisted(() => ({
  init: vi.fn(async () => {}),
  getCedarVersion: vi.fn(() => '4.9.1'),
  checkParsePolicySet: vi.fn(() => ({ type: 'success' })),
  validate: vi.fn(() => ({ type: 'success', validationErrors: [] })),
  formatPolicies: vi.fn(() => ({ type: 'success', formatted_policy: 'formatted' })),
}));

vi.mock('@cedar-policy/cedar-wasm/web', () => ({
  default: cedarMocks.init,
  getCedarVersion: cedarMocks.getCedarVersion,
  checkParsePolicySet: cedarMocks.checkParsePolicySet,
  validate: cedarMocks.validate,
  formatPolicies: cedarMocks.formatPolicies,
}));

import { useCedar } from '../hooks/useCedar';

describe('useCedar', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('initializes the /web WASM entry before exposing the hook', async () => {
    const { result } = renderHook(() => useCedar());

    expect(result.current.isReady).toBe(false);
    await waitFor(() => expect(result.current.isReady).toBe(true));

    expect(cedarMocks.init).toHaveBeenCalledTimes(1);
    expect(result.current.cedarVersion).toBe('4.9.1');
    expect(result.current.error).toBeNull();
  });

  it('reports WASM initialization failures without an unhandled rejection', async () => {
    cedarMocks.init.mockRejectedValueOnce(new Error('wasm init failed'));

    const { result } = renderHook(() => useCedar());

    await waitFor(() => expect(result.current.error?.message).toBe('wasm init failed'));
    expect(result.current.isReady).toBe(false);
  });

  it('validates, formats, and parses through the initialized WebAssembly module', async () => {
    const { result } = renderHook(() => useCedar());
    await waitFor(() => expect(result.current.isReady).toBe(true));

    expect(result.current.validate('permit(principal, action, resource);')).toEqual({
      success: true,
      errors: [],
    });
    expect(result.current.validate('permit(principal, action, resource);', '{}')).toEqual({
      success: true,
      errors: [],
    });
    expect(cedarMocks.validate).toHaveBeenCalledWith({
      schema: '{}',
      policies: { staticPolicies: 'permit(principal, action, resource);' },
    });

    expect(result.current.format('permit(principal, action, resource);')).toEqual({
      success: true,
      formatted: 'formatted',
    });
    expect(result.current.parse('permit(principal, action, resource);')).toEqual({
      success: true,
      errors: [],
    });
  });

  it('reports parse and validation failures from the WASM module', async () => {
    const { result } = renderHook(() => useCedar());
    await waitFor(() => expect(result.current.isReady).toBe(true));

    cedarMocks.checkParsePolicySet.mockReturnValueOnce({
      type: 'failure',
      errors: [{ message: 'bad policy' }],
    } as never);
    expect(result.current.parse('bad')).toEqual({ success: false, errors: ['bad policy'] });

    cedarMocks.validate.mockReturnValueOnce({
      type: 'success',
      validationErrors: [{ error: { message: 'validation failed' } }],
    } as never);
    expect(result.current.validate('bad', '{}')).toEqual({
      success: false,
      errors: ['validation failed'],
    });
  });
});
