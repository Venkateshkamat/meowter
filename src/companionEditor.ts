import * as vscode from 'vscode';
import { CatOverlay } from './catOverlay';

/**
 * The editor the small companion cats (the cursor cat and the gutter cat) live in: the active text editor, if it is an
 * editor tab (not an output or terminal one, nor a notebook cell).
 */
export function activeCompanionEditor(): vscode.TextEditor | undefined {
  const active = vscode.window.activeTextEditor;
  return active && CatOverlay.surfaces().some((s) => s.editor === active) ? active : undefined;
}
