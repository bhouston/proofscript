// Loaded only by the CLI child. Keep stdout available for its JSON report.
process.on('exit', () => console.error('peakKiB=' + process.resourceUsage().maxRSS));
