/**
 * Lightweight Monaco core API surface required by y-monaco (Range, Selection, SelectionDirection),
 * avoiding bundling the full 3 MB standalone Monaco browser bundle when @monaco-editor/react
 * loads the editor runtime via @monaco-editor/loader.
 */
export { Position } from 'monaco-editor/editor/common/core/position.js';
export { Range } from 'monaco-editor/editor/common/core/range.js';
export { Selection } from 'monaco-editor/editor/common/core/selection.js';
export { SelectionDirection } from 'monaco-editor/editor/common/standalone/standaloneEnums.js';
