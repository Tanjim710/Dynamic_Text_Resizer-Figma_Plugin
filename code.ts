const SETUP_WIDTH = 380;
const SETUP_HEIGHT = 435;
const BULK_WIDTH = 380;
const BULK_BASE_HEIGHT = 128;
const BULK_ROW_HEIGHT = 18;
const BULK_MAX_HEIGHT = 210;
const EMPTY_WIDTH = 380;
const EMPTY_HEIGHT = 110;
const DEFAULT_LONG_WORD_LIMIT = 16;

figma.showUI(__html__, { width: EMPTY_WIDTH, height: EMPTY_HEIGHT });

function getBulkWindowHeight(instanceCount: number): number {
  const visibleRows = Math.min(Math.max(instanceCount, 1), 4);
  const computed = BULK_BASE_HEIGHT + visibleRows * BULK_ROW_HEIGHT;
  return Math.min(computed, BULK_MAX_HEIGHT);
}

function broadcastSelectionState(): void {
  const selection = figma.currentPage.selection;

  if (selection.length === 1 && selection[0].type === 'TEXT') {
    const textNode = selection[0];
    const width = Math.round(textNode.width);
    const height = Math.round(textNode.height);
    const maxFontSize =
      typeof textNode.fontSize === 'number' ? Math.round(textNode.fontSize) : 16;

    figma.ui.resize(SETUP_WIDTH, SETUP_HEIGHT);
    figma.ui.postMessage({
      type: 'selection-state',
      mode: 'setup',
      layerName: textNode.name || 'Text Layer',
      width,
      height,
      maxFontSize,
    });
    return;
  }

  const textNodesSelected = selection.filter((node) => node.type === 'TEXT');
  const validInstances = selection.filter(
    (node): node is InstanceNode => node.type === 'INSTANCE' && node.mainComponent !== null
  );

  if (validInstances.length > 0) {
    const firstMaster = validInstances[0].mainComponent!;
    const savedW = firstMaster.getPluginData('targetWidth') || 'N/A';
    const savedH = firstMaster.getPluginData('targetHeight') || 'N/A';
    const ignoredCount = selection.length - validInstances.length;

    figma.ui.resize(BULK_WIDTH, getBulkWindowHeight(validInstances.length));
    figma.ui.postMessage({
      type: 'selection-state',
      mode: 'correction',
      count: validInstances.length,
      ignoredCount,
      targetWidth: savedW,
      targetHeight: savedH,
      instanceNames: validInstances.slice(0, 4).map((inst) => inst.name),
    });
    return;
  }

  if (textNodesSelected.length > 1) {
    figma.ui.resize(EMPTY_WIDTH, 125);
    figma.ui.postMessage({
      type: 'selection-state',
      mode: 'multi-text',
      count: textNodesSelected.length,
    });
    return;
  }

  figma.ui.resize(EMPTY_WIDTH, EMPTY_HEIGHT);
  figma.ui.postMessage({
    type: 'selection-state',
    mode: 'empty',
  });
}

figma.on('selectionchange', () => {
  broadcastSelectionState();
});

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

    if (!isVowel(prev) && isVowel(curr)) {
      score += 4;
    }
    if (prev.toLowerCase() === curr.toLowerCase()) {
      score -= 5;
    }
    if (!isVowel(prev) && !isVowel(curr)) {
      score -= 2;
    }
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
    const head = remaining.slice(0, splitAt);
    remaining = remaining.slice(splitAt);
    pieces.push(`${head}-\n`);
    safetyCounter++;
  }

  pieces.push(remaining);
  return pieces.join('');
}

function applySmartHyphenation(textNode: TextNode, fontSize: number): void {
  const original = textNode.characters;
  if (!original || original.trim().length === 0) {
    return;
  }

  const usableWidth = Math.max(40, textNode.width);
  const avgCharWidth = Math.max(4, fontSize * 0.52);
  const maxCharsPerLine = Math.max(8, Math.floor(usableWidth / avgCharWidth) - 2);
  const chunkLimit = Math.min(DEFAULT_LONG_WORD_LIMIT, maxCharsPerLine);

  const updated = original
    .split(/(\s+)/)
    .map((part) => {
      if (/^\s+$/.test(part)) {
        return part;
      }
      return hyphenateTokenSmart(part, chunkLimit);
    })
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

  let currentFontSize = safeMax;
  let isFitting = false;

  while (currentFontSize >= safeMin && !isFitting) {
    textNode.fontSize = currentFontSize;

    if (textNode.height <= targetHeight) {
      isFitting = true;
      break;
    }

    if (resizeMethodType === 'specific') {
      currentFontSize -= safeStep;
    } else {
      const nextSize = Math.round(currentFontSize * (1 - safeStep / 100));
      currentFontSize = nextSize < currentFontSize ? nextSize : currentFontSize - 1;
    }
  }

  if (!isFitting) {
    textNode.fontSize = safeMin;
    return { finalSize: safeMin, fitted: false };
  }

  return { finalSize: currentFontSize, fitted: true };
}

figma.ui.onmessage = async (msg) => {
  if (msg.type === 'ui-ready') {
    broadcastSelectionState();
    return;
  }

  if (msg.type === 'create-master') {
    const selection = figma.currentPage.selection;
    if (selection.length !== 1 || selection[0].type !== 'TEXT') {
      figma.notify('Please select exactly one text layer.', { error: true });
      return;
    }

    const textNode = selection[0];
    const targetWidth = Math.max(1, Math.round(textNode.width));
    const targetHeight = Math.max(1, Math.round(textNode.height));
    const maxFontSize =
      typeof textNode.fontSize === 'number' ? Math.round(textNode.fontSize) : 16;
    const minFontSize = Number(msg.minFontSize) || 12;
    const stepValue = Number(msg.stepValue) || 2;
    const resizeMethodType = msg.resizeMethodType === 'specific' ? 'specific' : 'percentage';
    const enableHyphenation = Boolean(msg.enableHyphenation);

    const bounds = textNode.absoluteBoundingBox;
    const parent =
      textNode.parent && 'appendChild' in textNode.parent
        ? textNode.parent
        : figma.currentPage;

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
    parent.appendChild(container);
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

    textNode.remove();
    figma.currentPage.selection = [container];

    figma.notify(`Master created (${targetWidth}x${targetHeight}px locked).`, { timeout: 2500 });

    if (msg.autoClose) {
      figma.closePlugin();
    }
    return;
  }

  if (msg.type === 'apply-bulk-constraints') {
    const selection = figma.currentPage.selection;
    let fixCount = 0;
    let warningCount = 0;
    let skippedCount = 0;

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

      if (!targetHeight || !maxFontSize || !minFontSize) {
        skippedCount++;
        continue;
      }

      const foundNode = node.findOne((n) => n.type === 'TEXT');
      if (!foundNode || foundNode.type !== 'TEXT') {
        skippedCount++;
        continue;
      }
      const textNode: TextNode = foundNode;

      const result = await fitTextNode(
        textNode,
        maxFontSize,
        minFontSize,
        targetHeight,
        resizeMethodType,
        stepValue,
        enableHyphenation
      );

      if (!result.fitted) {
        warningCount++;
      }
      fixCount++;
    }

    const skippedNote = skippedCount > 0 ? ` (${skippedCount} non-instance skipped)` : '';

    if (warningCount > 0) {
      figma.notify(
        `Fitted ${fixCount} instance(s). ${warningCount} hit the minimum font floor${skippedNote}.`,
        { error: true, timeout: 3500 }
      );
    } else {
      figma.notify(`Auto-fitted ${fixCount} instance(s) cleanly${skippedNote}.`, {
        timeout: 2500,
      });
    }

    if (msg.autoClose) {
      figma.closePlugin();
    }
  }
};
