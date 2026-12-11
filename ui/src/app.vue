<script setup lang="ts">
import { wallpaperState } from './stores/wallpaper-store';
</script>

<template>
  <main class="panel-shell">
    <h1>AGY Wallpaper</h1>
    <p>Loaded wallpapers: {{ wallpaperState.wallpapers.length }}</p>
  </main>
</template>
