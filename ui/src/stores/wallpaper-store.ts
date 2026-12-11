import { reactive } from 'vue';
import type { WallpaperItem } from '../../../src/wallpapers/types';

export interface WallpaperPanelState {
  wallpapers: WallpaperItem[];
  activeWallpaperId: string | null;
  enabled: boolean;
}

export const wallpaperState = reactive<WallpaperPanelState>({
  wallpapers: [],
  activeWallpaperId: null,
  enabled: true,
});
