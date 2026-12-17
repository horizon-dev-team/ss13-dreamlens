'use strict';
const path = require('node:path');
const { inside } = require('./dm');

// Derive the folder hierarchy from discovered DMI files only, not from every
// directory in the project. This also keeps empty ancestors out of the tree.
function assetInventory(root, paths) {
  const children = new Map([[root, new Map()]]);
  const files = [];
  const seen = new Set();
  const ignored = new Set(['node_modules', 'target', 'dist', 'build', '.git', '.venv']);
  for (const candidate of paths) {
    const file = path.resolve(candidate);
    if (!inside(root, file) || !/\.dmi$/i.test(file) || seen.has(file)) continue;
    const parts = path.relative(root, file).split(path.sep);
    if (parts.some(part => part.startsWith('.') || ignored.has(part))) continue;
    seen.add(file);
    files.push(file);
    let dir = root;
    for (let i = 0; i < parts.length; i++) {
      const label = parts[i], child = path.join(dir, label);
      const kind = i === parts.length - 1 ? 'dmi' : 'folder';
      children.get(dir).set(child, { label, kind, file: child });
      if (kind === 'folder' && !children.has(child)) children.set(child, new Map());
      dir = child;
    }
  }
  const order = (a, b) => Number(b.kind === 'folder') - Number(a.kind === 'folder') || a.label.localeCompare(b.label);
  return {
    files: files.sort((a, b) => a.localeCompare(b)),
    children: new Map([...children].map(([dir, nodes]) => [dir, [...nodes.values()].sort(order)])),
  };
}

// Retain the index into the unmodified vars array for source navigation.
// A variable belongs to the nearest type that supplies its effective value.
function groupResolvedVariables(chain, vars) {
  const byType = new Map(chain.map(type => [type, []]));
  vars.forEach((variable, index) => {
    if (!byType.has(variable.type)) byType.set(variable.type, []);
    byType.get(variable.type).push({ variable, index });
  });
  return [...byType].filter(([, rows]) => rows.length).map(([type, rows]) => ({
    type,
    rows: rows.sort((a, b) => a.variable.name.localeCompare(b.variable.name)),
  }));
}

module.exports = { assetInventory, groupResolvedVariables };
