// Export Chain PDF…: the whole chain as one PDF. The PDF export's presets
// (or each document's own settings) say how; then each member in turn is
// brought to the front, its numbering carried on from the one before (as
// Update Numbering; changed members are left unsaved), its pages printed through the same path as File >
// Export > PDF (format-pdf's makePdf) into a file of the job's in the main
// process, and let go again, so memory stays flat however long the chain.
// The main process puts the pieces together, in order, with their page
// labels carried on (bridge.chain.pdfBegin / pdfEnd).

import { ask, notify } from '/js/dialog.js';
import { ed, flash } from '/js/editor.js';
import { pdfExport } from '/js/doc.js';
import { pagesOf } from '/js/boards.js';
import { finishType } from '/js/tools/type.js';
import { documentList, switchTo } from '/js/tabs.js';
import * as loading from '/js/loading.js';
import { stepGate } from '/js/halt.js';
import * as chain from './chain.js';
import { act } from './panel.js';

const folderOf = (p) => String(p).split(/[\\/]/).slice(0, -1).join('\\');
const sizeText = (bytes) => (bytes >= 1048576 ? `${(bytes / 1048576).toFixed(bytes >= 10485760 ? 0 : 1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

export const exportChainPdf = () => act(async () => {
  const c = chain.current();
  if (!c?.members.length) throw new Error('There is no document chain to export. Make one with Extensions > Document Chain > New Chain….');
  const pdf = await import('/ext/format-pdf/pdf-export.js');
  finishType();
  const was = c.pdf || {};
  const v = await ask(`Export "${c.name}" as One PDF`, [
    { key: 'preset', label: 'Preset:', value: was.preset || 'print', options: [...Object.entries(pdf.PRESETS).map(([k, p]) => [k, p.name]), ['own', 'Each Document\'s Own Settings']] },
    { key: 'title', label: 'Title:', text: true, value: was.title || c.name },
    { key: 'author', label: 'Author:', text: true, value: was.author || '' },
    { key: 'view', label: 'Open the PDF when it is saved', check: true, value: !!was.view },
  ], ['Export']);
  if (!v) return;
  c.pdf = { preset: v.preset, title: v.title === c.name ? '' : v.title, author: v.author, view: v.view };
  chain.keepChain(c).catch((err) => console.error(err));
  const beside = c.file ? folderOf(c.file) : folderOf(c.members[0].path);
  const job = await window.bridge.chain.pdfBegin(`${beside}\\${c.name.replace(/[\\/:*?"<>|]/g, '-')}.pdf`);
  if (!job) return;

  const failed = [], numbered = [], n = c.members.length, before = chain.frontTab()?.id;
  const step = stepGate();
  let ok = false, next = null;
  try {
    for (let i = 0; i < n; i++) {
      await step();
      const name = chain.stem(c.members[i].path);
      try {
        await chain.bring(c, i);
      } catch (err) {
        if (err instanceof loading.Cancelled) throw err;
        failed.push(`${name}: ${err.message}`);
        next = null;
        continue;
      }
      // Its pages carry on from the one before, as Update Numbering does.
      if (i > 0 && chain.carryOn(next)) numbered.push(name);
      chain.measure(c.members[i]);
      next = c.members[i].last + 1;
      loading.begin('Exporting', `${c.name}.pdf, ${i + 1} of ${n}`);
      try {
        await loading.measure(`${name}: laying out the pages`, 0, 0.05, i, n);
        const doc = ed.doc;
        const s = v.preset === 'own' ? pdf.settingsOf(doc) : pdfExport({ ...pdf.PRESETS[v.preset], preset: v.preset });
        await pdf.makePdf(doc, { ...s, range: '' }, pagesOf(doc), name, { part: { token: job.token, index: i } });
        loading.check();
      } finally {
        pdf.forgetPictures();
        loading.end();
      }
      await chain.trim(c, before);
    }
    loading.begin('Exporting', `${c.name}.pdf`, { cancel: false });
    loading.step('Putting the pages together');
    const r = await window.bridge.chain.pdfEnd(job.token, { title: v.title || c.name, author: v.author });
    ok = true;
    loading.end();
    const also = numbered.length ? ` Numbering carried on in ${numbered.length} document${numbered.length === 1 ? '' : 's'}: Save All in Chain saves them.` : '';
    if (failed.length) notify(`Exported ${r.pages} pages (${sizeText(r.bytes)}) without these documents:${also}`, failed.join('\n'));
    else flash(`Exported ${r.pages} pages, ${sizeText(r.bytes)}.${also}`);
    if (v.view) window.bridge.showFile(r.path);
  } finally {
    loading.end();
    if (!ok) window.bridge.chain.pdfCancel(job.token);
    if (before != null && chain.frontTab()?.id !== before && documentList().some((d) => d.id === before)) await switchTo({ id: before });
    await chain.trim(c);
  }
});
