/** Exit successfully only if the mock Archivist preload rejects a real fetch. */
try {
  await fetch(process.argv[2]);
  process.exitCode = 1;
} catch (error) {
  if (error.cause?.code !== 'ERR_TEST_UNOWNED_ENDPOINT') throw error;
}
