import overlayCss from './styles/overlay.css';

// Keeps the stylesheet bundled until DOM mount and renderer modules are added.
export function getOverlayCss(): string {
  return overlayCss;
}
