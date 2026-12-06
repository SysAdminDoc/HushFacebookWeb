// The first screen's data as the page ships it: a blob whose require list holds the answer
// (marketplace-picks.jsonl and home-data-sjs.jsonl in tests/fixtures are live ones). JSON.parse
// sees the whole blob. A bare {data, extensions} through JSON.parse is an answer Facebook fetched,
// so nothing in it was drawn on the server.
export const inlineBlob = (answer) => ({ require: [['RelayPrefetchedStreamCache', 'next', [], ['adp_Test', { __bbox: { complete: true, result: answer } }]]] });

// The answer inside a blob from inlineBlob, after a rule has read it.
export const answerIn = (blob) => blob.require[0][3][1].__bbox.result;
