<!--
Component: LeaderFigure
Purpose: The outline of a crowned leader, standing in for the leader art of the game's own screens.
-->
<template>
  <svg class="leader-figure" viewBox="0 0 200 190" aria-hidden="true">
    <path d="M14 190c4-46 32-62 62-66l24 14 24-14c30 4 58 20 62 66z" />
    <path d="M66 62c0-18 14-28 34-28s34 10 34 28c0 32-16 56-34 56S66 94 66 62z" />
    <path d="M62 50l-4-32 20 14L100 6l22 26 20-14-4 32c-24-10-52-10-76 0z" />
  </svg>
</template>

<style scoped>
.leader-figure path {
  fill: color-mix(in srgb, var(--p-primary-color) 24%, var(--vd-page));
  stroke: var(--p-primary-color);
  stroke-opacity: 0.55;
}
</style>
