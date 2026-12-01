import React from 'react';
import type { TestResult } from '../services/diagnostics';
import { Spinner } from './common/Spinner';

const GUIDE_URL = 'https://github.com/b2renger/AInventory/blob/main/docs/SETUP.md';

/** Link to a section of the setup guide. */
export const guideUrl = (anchor: string): string => `${GUIDE_URL}#${anchor}`;

interface HelpLinksProps {
  links: { label: string; href: string }[];
}

/** "Where do I get this?" links shown under a settings field. */
export const HelpLinks: React.FC<HelpLinksProps> = ({ links }) => {
  if (links.length === 0) return null;
  return (
    <p className="mt-2 text-xs flex flex-wrap gap-x-4 gap-y-1">
      {links.map((link) => (
        <a key={link.href} href={link.href} target="_blank" rel="noreferrer" className="text-blue-600 dark:text-blue-400 hover:underline">
          {link.label} ↗
        </a>
      ))}
    </p>
  );
};

export interface TestState {
  loading: boolean;
  result: TestResult | null;
}

export const IDLE_TEST: TestState = { loading: false, result: null };

interface TestButtonProps {
  label: string;
  /** Shown while the request is running. */
  busyLabel?: string;
  state: TestState;
  disabled?: boolean;
  onRun: () => void;
}

/** A full-width "Test …" button with its green or red answer underneath. */
export const TestButton: React.FC<TestButtonProps> = ({ label, busyLabel = 'Testing…', state, disabled, onRun }) => (
  <div>
    <button
      type="button"
      onClick={onRun}
      disabled={state.loading || disabled}
      className="w-full inline-flex items-center justify-center gap-2 py-2 bg-slate-200 hover:bg-slate-300 dark:bg-slate-600 dark:hover:bg-slate-500 text-slate-800 dark:text-slate-100 text-sm font-medium rounded-lg transition-colors disabled:opacity-50"
    >
      {state.loading && <Spinner className="h-4 w-4 border-current" />}
      {state.loading ? busyLabel : label}
    </button>
    {state.result && (
      <div
        role="status"
        className={`mt-3 p-3 rounded-md border text-xs ${
          state.result.ok
            ? 'bg-green-50 dark:bg-green-900/30 border-green-200 dark:border-green-800 text-green-700 dark:text-green-300'
            : 'bg-red-50 dark:bg-red-900/30 border-red-200 dark:border-red-800 text-red-600 dark:text-red-300'
        }`}
      >
        {state.result.message}
      </div>
    )}
  </div>
);
