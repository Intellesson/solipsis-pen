// Variables and data merge, as Illustrator's: the Variables panel (Window >
// Variables), Text String, Visibility and Linked File variables bound to
// objects, data sets captured or imported from a CSV (or Illustrator's XML),
// and Export Data Sets…, a PNG or PDF per data set. data.js is the pure part,
// panel.js the panel, the data files and the export.

import { ed } from '/js/editor.js';
import { cleanVariables, cleanDatasets, cleanFrame, objectsById, boundObject, KIND_NAMES } from './data.js';
import {
  mount, render, unmountAll, panelMenu, variablesOf, datasetsOf, applyDataSet, captureDataSet,
  nextDataSet, previousDataSet, importDataSets, exportCsv, exportDataSets, makeDynamic, unbind, forgetPictures,
} from './panel.js';

const ICON = '<path d="M4 4.5h16v15H4z"/><path d="M4 9.5h16M4 14.5h16M9.5 4.5v15"/>';

// The agents' way in: list the variables and data sets, apply one.
function variablesTool(names) {
  return {
    name: 'variables',
    description: 'The Variables panel (data merge). action "list" lists the variables (name, type, the object each is bound to) and the data sets with their values, marking the one applied; "apply" applies a data set (by name, or number from 1) to the document, as one undo step: type takes the text, objects show or hide, pictures are replaced from the file path. Capturing, importing and exporting are commands: run_command with variables.capture, variables.import, variables.export-csv or variables.export-sets.',
    input_schema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'apply'] },
        set: { type: 'string', description: 'The data set\'s name or number (apply).' },
      },
      required: ['action'],
    },
    kind: (input) => (input.action === 'list' ? 'read' : 'edit'),
    label: (input) => (input.action === 'list' ? 'List the variables and data sets' : `Apply the data set ${input.set}`),
    async run({ action = 'list', set } = {}) {
      const vars = variablesOf(), ds = datasetsOf();
      if (action === 'list') {
        const objs = objectsById(ed.doc);
        const lines = vars.length ? vars.map((v) => {
          const o = boundObject(ed.doc, v, objs);
          return `- ${v.name} (${KIND_NAMES[v.kind]}), ${o ? `bound to ${names.short(o.id, 'o')}` : 'unbound'}`;
        }) : ['No variables.'];
        lines.push(ds.sets.length ? 'Data sets:' : 'No data sets.');
        ds.sets.forEach((s, i) => lines.push(`${i === ds.current ? '*' : ' '} ${i + 1}. ${s.name}: ${vars.map((v) => `${v.name}=${JSON.stringify(s.values[v.id] ?? '')}`).join(', ')}`));
        return lines.join('\n');
      }
      const want = String(set ?? '').trim();
      let i = ds.sets.findIndex((s) => s.name === want);
      if (i < 0 && /^\d+$/.test(want)) i = Number(want) - 1;
      if (!ds.sets[i]) throw new Error(`There is no data set "${want}". The data sets: ${ds.sets.map((s, k) => `${k + 1}. ${s.name}`).join(', ') || 'none'}.`);
      const r = await applyDataSet(i);
      return `Applied the data set ${i + 1}, ${r.set.name}.${r.missing.length ? ` These pictures could not be read, so the pictures before stayed: ${r.missing.join(', ')}.` : ''}`;
    },
  };
}

export function activate(api) {
  api.css('variables.css');
  api.doc.extend('variables', cleanVariables);
  api.doc.extend('datasets', cleanDatasets);
  api.doc.extend('datamerge', cleanFrame);

  api.panels.add({ id: 'variables', name: 'Variables', label: '&Variables', icon: ICON, mount, render, menu: panelMenu });

  api.commands.add('variables.capture', captureDataSet, { label: 'Capture Data Set' });
  api.commands.add('variables.next', nextDataSet, { label: 'Next Data Set' });
  api.commands.add('variables.previous', previousDataSet, { label: 'Previous Data Set' });
  api.commands.add('variables.make-dynamic', () => makeDynamic(false), { label: 'Make Dynamic' });
  api.commands.add('variables.make-visibility-dynamic', () => makeDynamic(true), { label: 'Make Visibility Dynamic' });
  api.commands.add('variables.unbind', unbind, { label: 'Unbind Variable' });
  api.commands.add('variables.import', importDataSets, { label: 'Import Data Sets…', dialog: true });
  api.commands.add('variables.export-csv', exportCsv, { label: 'Export Data Sets as CSV…', dialog: true });
  api.commands.add('variables.export-sets', exportDataSets, { label: 'Export Data Sets…', dialog: true });

  api.agent.tool(variablesTool(api.agent.names));
  api.onDispose(() => { unmountAll(); forgetPictures(); });
}
