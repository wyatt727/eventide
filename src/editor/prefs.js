// Editor preferences: theme, keyboard shortcuts and panel layout, saved in localStorage.
import { app } from './app.js';

const KEY = 'eventide.prefs.v1';
const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || '');

const DEFAULT_LAYOUT = {
  left: ['workspace', 'library'],
  right: ['properties', 'layers'],
  collapsed: [],
  leftWidth: 240,
  rightWidth: 300,
  hidden: [],
};

export const prefs = {
  theme: 'dark',
  shortcuts: {}, // command id -> combo string, overrides the command's default `keys`
  layout: structuredClone(DEFAULT_LAYOUT),
  gridSize: 16,
  showGrid: true,
  snap: true,
  autosave: true,
  keepAspect: false, // frame editor: resize handles keep the width:height ratio (Shift flips it while dragging)
  pixelPalette: 'eventide', // pixel editor: which palette shows next to the color picker
  pixelGrid: true, // pixel editor: pixel grid shown when zoomed in
};

export function loadPrefs() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || '{}');
    Object.assign(prefs, saved);
    prefs.layout = { ...structuredClone(DEFAULT_LAYOUT), ...(saved.layout || {}) };
  } catch {
    // ignore broken prefs
  }
  applyTheme();
}

export function savePrefs() {
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs));
  } catch {
    // storage full or blocked: prefs stay for this session
  }
  app.emit('prefs', prefs);
}

export function setPref(key, value) {
  prefs[key] = value;
  if (key === 'theme') applyTheme();
  savePrefs();
}

export function resetLayout() {
  prefs.layout = structuredClone(DEFAULT_LAYOUT);
  savePrefs();
}

export function applyTheme() {
  if (typeof document === 'undefined') return;
  document.documentElement.dataset.theme = prefs.theme === 'light' ? 'light' : 'dark';
}

// ---------------------------------------------------------------- shortcuts
/** Normalize a combo like "ctrl+shift+z" to "Ctrl+Shift+Z". */
export function normalizeCombo(combo) {
  if (!combo) return '';
  const parts = combo.split('+').map((s) => s.trim()).filter(Boolean);
  const mods = new Set();
  let key = '';
  for (const p of parts) {
    const l = p.toLowerCase();
    if (l === 'ctrl' || l === 'cmd' || l === 'meta' || l === 'mod') mods.add('Ctrl');
    else if (l === 'shift') mods.add('Shift');
    else if (l === 'alt' || l === 'option') mods.add('Alt');
    else key = p.length === 1 ? p.toUpperCase() : p[0].toUpperCase() + p.slice(1);
  }
  return [...['Ctrl', 'Alt', 'Shift'].filter((m) => mods.has(m)), key].filter(Boolean).join('+');
}

/** The combo a key event represents, in the same normalized form. */
export function comboFromEvent(e) {
  const mods = [];
  if (e.ctrlKey || e.metaKey) mods.push('Ctrl');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');
  let key = e.key;
  if (['Control', 'Shift', 'Alt', 'Meta'].includes(key)) return '';
  if (key === ' ') key = 'Space';
  else if (key.length === 1) key = key.toUpperCase();
  else if (key === 'Esc') key = 'Escape';
  else if (key === 'Del') key = 'Delete';
  // Use the physical key for digits/letters when Shift changes the character (Shift+1 -> "!").
  if (e.code && /^Key[A-Z]$/.test(e.code)) key = e.code.slice(3);
  else if (e.code && /^Digit\d$/.test(e.code)) key = e.code.slice(5);
  else if (e.code === 'Equal') key = '=';
  else if (e.code === 'Minus') key = '-';
  return [...mods, key].join('+');
}

export function shortcutFor(commandId) {
  if (Object.prototype.hasOwnProperty.call(prefs.shortcuts, commandId)) return normalizeCombo(prefs.shortcuts[commandId]);
  const c = app.commands.get(commandId);
  return c && c.keys ? normalizeCombo(c.keys) : '';
}

export function setShortcut(commandId, combo) {
  prefs.shortcuts[commandId] = normalizeCombo(combo);
  savePrefs();
}

export function resetShortcuts() {
  prefs.shortcuts = {};
  savePrefs();
}

/** Human label: on macOS show the Command symbol words. */
export function displayCombo(combo) {
  if (!combo) return '';
  return IS_MAC ? combo.replace(/\bCtrl\b/g, 'Cmd').replace(/\bAlt\b/g, 'Option') : combo;
}

export function commandForCombo(combo) {
  if (!combo) return null;
  for (const id of app.commands.keys()) if (shortcutFor(id) === combo) return id;
  return null;
}
