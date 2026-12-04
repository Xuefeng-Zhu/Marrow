import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, cleanup, render, screen } from '@testing-library/react';
import type { Frame, PoseSource } from 'marrow-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSource } from '../services/source';
import type { RunSnapshot } from '../session/controller';
import { TEST_BY_ID } from '../tests';
import { PosePreview } from './PosePreview';
import { Run } from './Run';
import { stubCanvas } from './testUtils';
import styles from './ui.module.css';

/**
 * Review finding P2 #5: Steady's overlay was a fixed 640x480 canvas (a 16:9 camera squeezed the skeleton to
 * 75% of its width) and was not mirrored in camera mode, unlike the mirrored camera view the design describes.
 */

vi.mock('../services/source', () => ({ createSource: vi.fn() }));

const test = TEST_BY_ID['knee-flexion-left'];

const frame = (t: number, aspect?: number): Frame => ({
  t,
  landmarks: Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, z: 0, visibility: 1 })),
  ...(aspect === undefined ? {} : { aspect }),
});

function fakeSource() {
  const frameFns = new Set<(f: Frame) => void>();
  const source: PoseSource = {
    start: async () => undefined,
    stop: () => undefined,
    onFrame: (fn) => (frameFns.add(fn), () => frameFns.delete(fn)),
    onPoseLost: () => () => undefined,
    onError: () => () => undefined,
  };
  return { source, emit: (f: Frame) => act(() => frameFns.forEach((fn) => fn(f))) };
}

const canvas = () => screen.getByRole('img') as HTMLCanvasElement;

const snapshot: RunSnapshot = { phase: 'running', countdown: null, elapsedMs: 0, remainingMs: 30000, value: null, reps: 0, prompt: '' };
const runProps = {
  test,
  snapshot,
  prompt: '',
  voice: { available: false, on: false, set: () => undefined },
  onStop: () => undefined,
  onDone: () => undefined,
};

beforeEach(() => stubCanvas());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('PosePreview canvas shape', () => {
  it('takes the camera aspect ratio and is mirrored in camera mode', async () => {
    const { source, emit } = fakeSource();
    vi.mocked(createSource).mockResolvedValue(source);
    render(<PosePreview test={test} mode="camera" onError={() => undefined} />);
    await act(async () => undefined);
    emit(frame(0, 16 / 9));
    expect(canvas().width).toBe(640);
    expect(canvas().height).toBe(360);
    expect(styles.mirror).toBeTruthy();
    expect(canvas().classList.contains(styles.mirror!)).toBe(true);
  });

  it('keeps 4:3 for a clip without aspect and is not mirrored in demo mode', async () => {
    const { source, emit } = fakeSource();
    vi.mocked(createSource).mockResolvedValue(source);
    render(<PosePreview test={test} mode="demo" onError={() => undefined} />);
    await act(async () => undefined);
    emit(frame(0));
    expect(canvas().height).toBe(480);
    expect(canvas().classList.contains(styles.mirror!)).toBe(false);
  });
});

describe('canvas size limits (a11y review: portrait camera)', () => {
  it('caps the drawn height so the prompt and Stop stay on screen with a portrait camera', () => {
    const css = readFileSync(join(process.cwd(), 'src/ui/ui.module.css'), 'utf8');
    const rule = /\.canvas\s*\{([^}]*)\}/.exec(css)![1]!;
    expect(rule).toMatch(/max-height:\s*\d+vh/);
    expect(rule).toMatch(/width:\s*auto/);
  });

  it('starts the run canvas at the last camera aspect, so it does not jump on the first frame', async () => {
    const { source, emit } = fakeSource();
    vi.mocked(createSource).mockResolvedValue(source);
    const preview = render(<PosePreview test={test} mode="camera" onError={() => undefined} />);
    await act(async () => undefined);
    emit(frame(0, 16 / 9));
    preview.unmount();
    render(<Run {...runProps} frameRef={{ current: null }} mirror />);
    expect(canvas().height).toBe(360);
  });
});

describe('Run canvas shape', () => {
  const props = runProps;

  it('takes the frame aspect ratio and mirrors when asked (camera mode)', () => {
    render(<Run {...props} frameRef={{ current: frame(0, 16 / 9) }} mirror />);
    expect(canvas().height).toBe(360);
    expect(canvas().classList.contains(styles.mirror!)).toBe(true);
  });

  it('is 4:3 and not mirrored for a demo clip', () => {
    render(<Run {...props} frameRef={{ current: frame(0) }} mirror={false} />);
    expect(canvas().height).toBe(480);
    expect(canvas().classList.contains(styles.mirror!)).toBe(false);
  });
});
