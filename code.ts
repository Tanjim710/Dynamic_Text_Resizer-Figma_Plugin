const DEFAULT_WIDTH = 380;
const DEFAULT_HEIGHT = 200; // the UI measures its content and asks for the real height
const MIN_W = 340;
const MAX_W = 600;
const MIN_H = 110;
const MAX_H = 720;
const MAX_NAMES = 20;
const DEFAULT_LONG_WORD_LIMIT = 16;

figma.showUI(__html__, { width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT });

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

// Largest font size in a layer, including mixed-size text (old code silently used 16).
function readMaxFontSize(t: TextNode): number {
  if (typeof t.fontSize === 'number') return Math.round(t.fontSize);
  let max = 0;
  const n = Math.min(t.characters.length, 2000);
  for (let i = 0; i < n; i++) {
    const s = t.getRangeFontSize(i, i + 1);
    if (typeof s === 'number' && s > max) max = s;
  }
  return Math.round(max) || 16;
}

// NOTE: no figma.ui.resize() here any more. The UI owns its own size (see 'resize-ui'),
// so a selection change no longer overrides the layout or the user's drag-resize.
function broadcastSelectionState(): void {
  const selection = figma.currentPage.selection;

  if (selection.length === 1 && selection[0].type === 'TEXT') {
    const textNode = selection[0];
    figma.ui.postMessage({
      type: 'selection-state',
      mode: 'setup',
      layerName: textNode.name || 'Text Layer',
      width: Math.round(textNode.width),
      height: Math.round(textNode.height),
      maxFontSize: readMaxFontSize(textNode),
    });
    return;
  }

  const textNodesSelected = selection.filter((node) => node.type === 'TEXT');
  const validInstances = selection.filter(
    (node): node is InstanceNode => node.type === 'INSTANCE' && node.mainComponent !== null
  );

  if (validInstances.length > 0) {
    const firstMaster = validInstances[0].mainComponent!;
    figma.ui.postMessage({
      type: 'selection-state',
      mode: 'correction',
      count: validInstances.length,
      ignoredCount: selection.length - validInstances.length,
      targetWidth: firstMaster.getPluginData('targetWidth') || 'N/A',
      targetHeight: firstMaster.getPluginData('targetHeight') || 'N/A',
      instanceNames: validInstances.slice(0, MAX_NAMES).map((inst) => inst.name),
    });
    return;
  }

  figma.ui.postMessage(
    textNodesSelected.length > 1
      ? { type: 'selection-state', mode: 'multi-text', count: textNodesSelected.length }
      : { type: 'selection-state', mode: 'empty' }
  );
}

figma.on('selectionchange', broadcastSelectionState);

async function loadAllFontsForTextNode(textNode: TextNode): Promise<void> {
  if (textNode.characters.length === 0) {
    if (textNode.fontName !== figma.mixed) {
      await figma.loadFontAsync(textNode.fontName);
    }
    return;
  }

  if (textNode.fontName === figma.mixed) {
    const fonts = textNode.getRangeAllFontNames(0, textNode.characters.length);
    const seen = new Set<string>();
    for (const font of fonts) {
      const key = `${font.family}::${font.style}`;
      if (!seen.has(key)) {
        seen.add(key);
        await figma.loadFontAsync(font);
      }
    }
  } else {
    await figma.loadFontAsync(textNode.fontName);
  }
}

function isVowel(ch: string): boolean {
  return /^[aeiouyäöüAEIOUYÄÖÜ]$/.test(ch);
}

function findSensibleSplitIndex(token: string, idealMax: number): number {
  const minSplit = Math.max(4, Math.floor(idealMax * 0.55));
  const maxSplit = Math.min(token.length - 3, idealMax);

  if (maxSplit <= minSplit) {
    return Math.max(1, Math.min(token.length - 1, idealMax));
  }

  const suffixes = ['ung', 'heit', 'keit', 'tion', 'ment', 'ness', 'ing', 'er', 'en'];
  for (let i = maxSplit; i >= minSplit; i--) {
    const prefixSlice = token.slice(0, i).toLowerCase();
    for (const suf of suffixes) {
      if (prefixSlice.endsWith(suf) && i - suf.length >= 3) {
        return i;
      }
    }
  }

  let bestIndex = maxSplit;
  let bestScore = -999;

  for (let i = minSplit; i <= maxSplit; i++) {
    const prev = token[i - 1];
    const curr = token[i];
    let score = 0;

    if (!isVowel(prev) && isVowel(curr)) score += 4;
    if (prev.toLowerCase() === curr.toLowerCase()) score -= 5;
    if (!isVowel(prev) && !isVowel(curr)) score -= 2;
    score -= (maxSplit - i) * 0.25;

    if (score > bestScore) {
      bestScore = score;
      bestIndex = i;
    }
  }

  return bestIndex;
}

function hyphenateTokenSmart(token: string, maxChunkChars: number): string {
  if (token.length <= maxChunkChars || token.includes('-') || token.includes('\n')) {
    return token;
  }

  const pieces: string[] = [];
  let remaining = token;
  let safetyCounter = 0;

  while (remaining.length > maxChunkChars && safetyCounter < 12) {
    const splitAt = findSensibleSplitIndex(remaining, maxChunkChars);
    pieces.push(`${remaining.slice(0, splitAt)}-\n`);
    remaining = remaining.slice(splitAt);
    safetyCounter++;
  }

  pieces.push(remaining);
  return pieces.join('');
}

function applySmartHyphenation(textNode: TextNode, fontSize: number): void {
  const original = textNode.characters;
  if (!original || original.trim().length === 0) return;

  const usableWidth = Math.max(40, textNode.width);
  const avgCharWidth = Math.max(4, fontSize * 0.52);
  const maxCharsPerLine = Math.max(8, Math.floor(usableWidth / avgCharWidth) - 2);
  const chunkLimit = Math.min(DEFAULT_LONG_WORD_LIMIT, maxCharsPerLine);

  const updated = original
    .split(/(\s+)/)
    .map((part) => (/^\s+$/.test(part) ? part : hyphenateTokenSmart(part, chunkLimit)))
    .join('');

  if (updated !== original) {
    textNode.characters = updated;
  }
}

async function fitTextNode(
  textNode: TextNode,
  maxFontSize: number,
  minFontSize: number,
  targetHeight: number,
  resizeMethodType: string,
  stepValue: number,
  enableHyphenation: boolean
): Promise<{ finalSize: number; fitted: boolean }> {
  await loadAllFontsForTextNode(textNode);

  if (textNode.textAutoResize !== 'HEIGHT') {
    textNode.textAutoResize = 'HEIGHT';
  }

  const safeMin = Math.max(1, minFontSize);
  const safeMax = Math.max(safeMin, maxFontSize);
  const safeStep = stepValue > 0 ? stepValue : 2;

  if (enableHyphenation) {
    applySmartHyphenation(textNode, safeMax);
  }

  // Fixed: the old loop could jump past the minimum (e.g. 74 -> 39 with a 5px step)
  // and report "not fitted" without ever testing the minimum size itself.
  let size = safeMax;
  while (true) {
    textNode.fontSize = size;
    if (textNode.height <= targetHeight) {
      return { finalSize: size, fitted: true };
    }
    if (size <= safeMin) break;

    const next =
      resizeMethodType === 'specific'
        ? size - safeStep
        : Math.round(size * (1 - safeStep / 100));
    size = Math.max(safeMin, next < size ? next : size - 1);
  }

  textNode.fontSize = safeMin;
  return { finalSize: safeMin, fitted: false };
}

function report(ok: boolean, message: string): void {
  figma.ui.postMessage({ type: 'operation-result', ok, message });
}

async function createMaster(msg: any): Promise<void> {
  const selection = figma.currentPage.selection;
  if (selection.length !== 1 || selection[0].type !== 'TEXT') {
    figma.notify('Please select exactly one text layer.', { error: true });
    report(false, 'Select exactly one text layer.');
    return;
  }

  const textNode = selection[0];
  const targetWidth = Math.max(1, Math.round(textNode.width));
  const targetHeight = Math.max(1, Math.round(textNode.height));
  const maxFontSize = readMaxFontSize(textNode);
  const minFontSize = Number(msg.minFontSize) || 12;
  const stepValue = Number(msg.stepValue) || 2;
  const resizeMethodType = msg.resizeMethodType === 'specific' ? 'specific' : 'percentage';
  const enableHyphenation = Boolean(msg.enableHyphenation);

  const bounds = textNode.absoluteBoundingBox;
  const parent =
    textNode.parent && 'appendChild' in textNode.parent ? textNode.parent : figma.currentPage;
  // Keep the master at the original layer position (matters inside auto layout).
  const originalIndex = (parent as ChildrenMixin).children.indexOf(textNode);

  const textClone = textNode.clone();
  textClone.x = 0;
  textClone.y = 0;

  if (msg.rerunOnMaster) {
    await fitTextNode(
      textClone,
      maxFontSize,
      minFontSize,
      targetHeight,
      resizeMethodType,
      stepValue,
      enableHyphenation
    );
  }

  const container = figma.createComponent();
  container.name = `${textNode.name || 'Title'}/Dynamic Resizer Master`;
  if (originalIndex >= 0) {
    parent.insertChild(originalIndex, container);
  } else {
    parent.appendChild(container);
  }
  container.resizeWithoutConstraints(targetWidth, targetHeight);

  if (parent === figma.currentPage && bounds) {
    container.x = bounds.x;
    container.y = bounds.y;
  } else {
    container.x = textNode.x;
    container.y = textNode.y;
  }

  container.appendChild(textClone);

  container.setPluginData('targetWidth', targetWidth.toString());
  container.setPluginData('targetHeight', targetHeight.toString());
  container.setPluginData('maxFontSize', maxFontSize.toString());
  container.setPluginData('minFontSize', minFontSize.toString());
  container.setPluginData('resizeMethodType', resizeMethodType);
  container.setPluginData('stepValue', stepValue.toString());
  container.setPluginData('enableHyphenation', enableHyphenation ? 'true' : 'false');
  container.setPluginData('textLayerName', textClone.name); // lets bulk-fit find the right layer

  textNode.remove();
  figma.currentPage.selection = [container];
  figma.commitUndo();

  const message = `Master created (${targetWidth}×${targetHeight}px locked).`;
  figma.notify(message, { timeout: 2500 });
  report(true, message);
  if (msg.autoClose) figma.closePlugin();
}

async function applyBulk(msg: any): Promise<void> {
  const selection = figma.currentPage.selection;
  let fixCount = 0;
  let warningCount = 0;
  let skippedCount = 0;
  let noMasterData = 0;

  for (const node of selection) {
    if (node.type !== 'INSTANCE' || !node.mainComponent) {
      skippedCount++;
      continue;
    }

    const master = node.mainComponent;
    const targetHeight = parseFloat(master.getPluginData('targetHeight') || '0');
    const maxFontSize = parseFloat(master.getPluginData('maxFontSize') || '0');
    const minFontSize = parseFloat(master.getPluginData('minFontSize') || '0');
    const stepValue = parseFloat(master.getPluginData('stepValue') || '0');
    const resizeMethodType = master.getPluginData('resizeMethodType') || 'percentage';
    const enableHyphenation = master.getPluginData('enableHyphenation') === 'true';
    const layerName = master.getPluginData('textLayerName');

    if (!targetHeight || !maxFontSize || !minFontSize) {
      noMasterData++;
      continue;
    }

    // Prefer the layer the master was built from; fall back to the first text layer.
    const foundNode =
      (layerName && node.findOne((n) => n.type === 'TEXT' && n.name === layerName)) ||
      node.findOne((n) => n.type === 'TEXT');
    if (!foundNode || foundNode.type !== 'TEXT') {
      skippedCount++;
      continue;
    }

    const result = await fitTextNode(
      foundNode,
      maxFontSize,
      minFontSize,
      targetHeight,
      resizeMethodType,
      stepValue,
      enableHyphenation
    );
    if (!result.fitted) warningCount++;
    fixCount++;
  }

  figma.commitUndo();

  if (fixCount === 0) {
    const why =
      noMasterData > 0
        ? 'These instances have no Master data. Create a Master first.'
        : 'No text layers found to fit.';
    figma.notify(why, { error: true });
    report(false, why);
    return;
  }

  const notes = [
    skippedCount > 0 ? `${skippedCount} skipped` : '',
    noMasterData > 0 ? `${noMasterData} without Master data` : '',
  ].filter(Boolean);
  const noteText = notes.length ? ` (${notes.join(', ')})` : '';

  if (warningCount > 0) {
    const message = `Fitted ${fixCount}. ${warningCount} hit the minimum font floor${noteText}.`;
    figma.notify(message, { error: true, timeout: 3500 });
    report(false, message);
  } else {
    const message = `Auto-fitted ${fixCount} instance${fixCount === 1 ? '' : 's'} cleanly${noteText}.`;
    figma.notify(message, { timeout: 2500 });
    report(true, message);
  }

  if (msg.autoClose) figma.closePlugin();
}

figma.ui.onmessage = async (msg) => {
  try {
    if (msg.type === 'ui-ready') {
      broadcastSelectionState();
    } else if (msg.type === 'resize-ui') {
      // Previously missing: the UI sent this, but nothing handled it.
      figma.ui.resize(
        clamp(Math.round(Number(msg.width) || DEFAULT_WIDTH), MIN_W, MAX_W),
        clamp(Math.round(Number(msg.height) || DEFAULT_HEIGHT), MIN_H, MAX_H)
      );
    } else if (msg.type === 'create-master') {
      await createMaster(msg);
    } else if (msg.type === 'apply-bulk-constraints') {
      await applyBulk(msg);
    }
  } catch (err) {
    // e.g. a missing font makes loadFontAsync throw; without this the UI hangs silently.
    const detail = err instanceof Error ? err.message : String(err);
    figma.notify(`Something went wrong: ${detail}`, { error: true, timeout: 4000 });
    report(false, `Something went wrong: ${detail}`);
  }
};
