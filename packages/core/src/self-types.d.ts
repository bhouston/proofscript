// TypeScript build counterparts of the verifier's numeric and Node packs.
// Kept local to this project. The verifier reads the selected packs directly.
type NodePerformance = Pick<typeof performance, 'now'>;
type float64 = number;
