import type { DialogMap } from './axf/react';
import { SuggestionsDialog } from './views/Catalog';
import { InstallWizardDialog, LibraryPickerDialog, OpenProjectDialog, UiImportWizardDialog } from './views/Wizards';
import { NewAppDialog } from './views/Boilerplates';
import { AddFeatureDialog } from './views/Plan';
import { NewLibraryDialog } from './views/LibraryTemplates';
import { TokenDialog as ApiTokenDialog } from './axf/libs/apiclient';
import { consoleTokens } from './api';
import { HomeCardDialog } from './views/HomeCards';
import type { CardData } from './axf/core/engines/card-rules.mjs';
import { PALETTE_DIALOG, SearchPalette } from './control/SearchPalette';

/** Dialog: the console token (AXF_TOKEN) for writes when the API is deployed with one (the API client library's TokenDialog). */
function TokenDialog({ close }: { close: () => void }) {
  return (
    <ApiTokenDialog tokens={consoleTokens} close={close} placeholder="AXF_TOKEN" ariaLabel="Console token"
      description="Writes (plan edits, installs) need the AXF_TOKEN that install-console.sh printed. It is kept only in this browser. The same token connects Claude to this console's MCP endpoint at /mcp."
      savedToast="Console token saved in this browser" clearedToast="Console token cleared" />
  );
}

export const dialogs: DialogMap = {
  token: { title: 'Console token', icon: 'lock', render: (_p, close) => <TokenDialog close={close} /> },
  newlib: { title: 'New library from a template', icon: 'plus', render: (p, close) => <NewLibraryDialog templateId={String(p.template ?? '')} close={close} /> },
  'plan-add': { title: 'Add a feature to the plan', icon: 'plus', render: (_p, close) => <AddFeatureDialog close={close} /> },
  suggest: { title: 'Suggested features', icon: 'sparkles', render: (p, close) => <SuggestionsDialog itemId={String(p.item ?? '')} close={close} /> },
  libpicker: { title: 'Build a library', icon: 'box', render: (p, close) => <LibraryPickerDialog libraryId={String(p.library ?? '')} close={close} /> },
  install: { title: 'Install library', icon: 'download', render: (p, close) => <InstallWizardDialog libraryId={String(p.library ?? '')} close={close} /> },
  uiimport: { title: 'Import UI library', icon: 'download', render: (p, close) => <UiImportWizardDialog sourceId={String(p.source ?? '')} close={close} /> },
  'home-card': { title: 'Card', icon: 'chart', render: (p, close) => <HomeCardDialog id={String(p.id ?? p.arg ?? '') || undefined} draft={p.draft as CardData | undefined} at={typeof p.at === 'number' ? p.at : undefined} close={close} /> },
  project: { title: 'Open project', icon: 'folder', render: (_p, close) => <OpenProjectDialog close={close} /> },
  // console-control@1 search palette (Ctrl+K, console.control.search, ?axf-cmd=search&q=)
  [PALETTE_DIALOG]: { title: 'Search the console', icon: 'search', render: (p, close) => <SearchPalette initial={String(p.q ?? p.arg ?? '')} close={close} /> },
  newapp: { title: 'Create app from boilerplate', icon: 'rocket', render: (p, close) => <NewAppDialog boilerplateId={String(p.boilerplate ?? '')} close={close} /> },
};
