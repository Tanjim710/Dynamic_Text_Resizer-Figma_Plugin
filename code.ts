const SETUP_WIDTH = 380;
const SETUP_HEIGHT = 435;
const BULK_WIDTH = 380;
const BULK_HEIGHT = 115;
const EMPTY_WIDTH = 380;
const EMPTY_HEIGHT = 100;

figma.showUI(__html__, { width: EMPTY_WIDTH, height: EMPTY_HEIGHT });

function broadcastSelectionState() {
  const selection = figma.currentPage.selection;

  if (selection.length === 1 && selection[0].type === 'TEXT') {
    const textNode = selection[0] as TextNode;
    const width = Math.round(textNode.width);
    const height = Math.round(textNode.height);
    const fontSize = typeof textNode.fontSize === 'number' ? Math.round(textNode.fontSize) : 16;

    figma.ui.resize(SETUP_WIDTH, SETUP_HEIGHT);
    figma.ui.postMessage({
      type: 'selection-state',
      mode: 'setup',
      layerName: textNode.name || 'Text Layer',
      width,
      height,
      maxFontSize: fontSize
    });
    return;
  }

  // Check if selection contains component instances linked to a Dynamic Resizer Master
  const validInstances = selection.filter(
    (node): node is InstanceNode => node.type === 'INSTANCE' && node.mainComponent !== null
  );

  if (validInstances.length > 0) {
    const firstMaster = validInstances[0].mainComponent!;
    const savedW = firstMaster.getPluginData('targetWidth') || '—';
    const savedH = firstMaster.getPluginData('targetHeight') || '—';

    figma.ui.resize(BULK_WIDTH, BULK_HEIGHT);
    figma.ui.postMessage({
      type: 'selection-state',
      mode: 'correction',
      count: validInstances.length,
      targetWidth: savedW,
      targetHeight: savedH,
      instanceNames: validInstances.map(i => i.name).slice(0, 3)
    });
    return;
  }

  figma.ui.resize(EMPTY_WIDTH, EMPTY_HEIGHT);
  figma.ui.postMessage({
    type: 'selection-state',
    mode: 'empty'
  });
}

// Listen to live selection changes on the Figma canvas
figma.on('selectionchange', () => {
  broadcastSelectionState();
});

async function fitTextNode(
  textNode: TextNode,
  maxFontSize: number,
  minFontSize: number,
  targetHeight: number,
  resizeMethodType: string,
  stepValue: number
): Promise<{ finalSize: number; fitted: boolean }> {
  if (textNode.fontName === figma.mixed) {
    const firstFont = textNode.getRangeFontName(0, 1) as FontName;
    await figma.loadFontAsync(firstFont);
  } else {
    await figma.loadFontAsync(textNode.fontName as FontName);
  }

  let currentFontSize = maxFontSize;
  let isFitting = false;

  while (currentFontSize >= minFontSize && !isFitting) {
    textNode.fontSize = currentFontSize;

    if (textNode.height <= targetHeight) {
      isFitting = true;
      break;
    }

    if (resizeMethodType === 'specific') {
      currentFontSize -= stepValue;
    } else {
      const nextSize = Math.round(currentFontSize * (1 - stepValue / 100));
      currentFontSize = nextSize < currentFontSize ? nextSize : currentFontSize - 1;
    }
  }

  if (!isFitting) {
    textNode.fontSize = minFontSize;
    return { finalSize: minFontSize, fitted: false };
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

    const textNode = selection[0] as TextNode;
    const targetWidth = Math.round(textNode.width);
    const targetHeight = Math.round(textNode.height);
    const maxFontSize = typeof textNode.fontSize === 'number' ? Math.round(textNode.fontSize) : 16;

    const textClone = textNode.clone();
    textClone.x = 0;
    textClone.y = 0;

    if (msg.rerunOnMaster) {
      await fitTextNode(
        textClone,
        maxFontSize,
        msg.minFontSize,
        targetHeight,
        msg.resizeMethodType,
        msg.stepValue
      );
    }

    const container = figma.createComponent();
    container.name = `${textNode.name || 'Title'}/Dynamic Resizer Master`;
    container.resizeWithoutConstraints(targetWidth, targetHeight);
    container.x = textNode.x;
    container.y = textNode.y;
    container.appendChild(textClone);

    // Save dynamic rules as component metadata
    container.setPluginData('targetWidth', targetWidth.toString());
    container.setPluginData('targetHeight', targetHeight.toString());
    container.setPluginData('maxFontSize', maxFontSize.toString());
    container.setPluginData('minFontSize', msg.minFontSize.toString());
    container.setPluginData('resizeMethodType', msg.resizeMethodType);
    container.setPluginData('stepValue', msg.stepValue.toString());

    textNode.remove();
    figma.currentPage.selection = [container];

    figma.notify(`Master created (${targetWidth}×${targetHeight}px locked).`, { timeout: 2500 });

    if (msg.autoClose) {
      figma.closePlugin();
    }
    return;
  }

  if (msg.type === 'apply-bulk-constraints') {
    const selection = figma.currentPage.selection;
    let fixCount = 0;
    let warningCount = 0;

    for (const node of selection) {
      if (node.type !== 'INSTANCE' || !node.mainComponent) continue;

      const master = node.mainComponent;
      const targetHeight = parseFloat(master.getPluginData('targetHeight') || '0');
      const maxFontSize = parseFloat(master.getPluginData('maxFontSize') || '0');
      const minFontSize = parseFloat(master.getPluginData('minFontSize') || '0');
      const stepValue = parseFloat(master.getPluginData('stepValue') || '0');
      const resizeMethodType = master.getPluginData('resizeMethodType') || 'percentage';

      if (!targetHeight || !maxFontSize || !minFontSize) continue;

      const textNode = node.findOne((n) => n.type === 'TEXT') as TextNode | null;
      if (!textNode) continue;

      const result = await fitTextNode(
        textNode,
        maxFontSize,
        minFontSize,
        targetHeight,
        resizeMethodType,
        stepValue
      );

      if (!result.fitted) {
        warningCount++;
      }
      fixCount++;
    }

    if (warningCount > 0) {
      figma.notify(`Fitted ${fixCount} instance(s). ${warningCount} hit the minimum font floor.`, {
        error: true,
        timeout: 3500
      });
    } else {
      figma.notify(`Auto-fitted ${fixCount} instance(s) cleanly.`, { timeout: 2500 });
    }

    if (msg.autoClose) {
      figma.closePlugin();
    }
  }
};
