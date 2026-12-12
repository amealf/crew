export function useNativeTitlebarHeight(): number {
  return 0;
}

export function windowControlsOverlayHeight(): number {
  return 0;
}

export function onWindowControlsOverlayGeometryChange(_listener: () => void): () => void {
  return () => {};
}
