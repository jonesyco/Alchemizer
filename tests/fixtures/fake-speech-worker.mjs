// Stand-in for the Kokoro worker: same protocol, but "speaks" a tone whose
// length follows the text, so pipeline tests run without the 330 MB model.
//   argv[2] === 'fail-init'  → reports a failed model download
//   text containing CRASH    → the process dies
//   text containing BROKEN   → that passage fails
//   argv[2] === 'jitter'     → replies after a random delay, so parallel replies arrive out of order
const mode = process.argv[2] ?? '';
const send = (m) => process.send(m);
process.on('message', (m) => {
  if (m.type === 'init') {
    if (mode === 'fail-init') return send({ type: 'error', fatal: true, message: 'fetch failed: getaddrinfo ENOTFOUND huggingface.co' });
    for (const fraction of [0.25, 0.5, 1]) send({ type: 'download', fraction });
    return send({ type: 'ready' });
  }
  if (m.type === 'synth') {
    if (m.text.includes('CRASH')) process.exit(3);
    if (m.text.includes('BROKEN')) return send({ type: 'error', id: m.id, message: 'bad tokens' });
    const rate = 24000;
    const pad = Math.round(rate * 0.1);
    const voiced = Math.round((rate * 0.004 * m.text.length) / m.speed);
    const samples = new Float32Array(pad + voiced + pad);
    for (let i = 0; i < voiced; i++) samples[pad + i] = 0.3 * Math.sin((2 * Math.PI * 220 * i) / rate);
    if (mode === 'jitter') setTimeout(() => send({ type: 'audio', id: m.id, samples }), Math.random() * 40);
    else send({ type: 'audio', id: m.id, samples });
  }
});
process.on('disconnect', () => process.exit(0));
