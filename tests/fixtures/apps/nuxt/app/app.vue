<script setup lang="ts">
const surum = useState("surum", () => useRuntimeConfig().surum);
</script>

<template>
  <p>nuxt-{{ surum }}</p>
</template>
