import * as d3 from "https://cdn.jsdelivr.net/npm/d3@7.9.0/+esm";

const MAX_TABLE_COLUMNS = 60;

const resolveApiBase = () => {
  const origin = window.location.origin || '';
  if (origin.startsWith('http')) {
    return origin.replace(/\/$/, '');
  }
  return 'http://localhost:8000';
};

const API_BASE = resolveApiBase();

// Debug logging helper
const debug = {
  enabled: true, // Set to false to disable debug logs
  log: function(message, data = null) {
    if (!this.enabled) return;
    const timestamp = new Date().toLocaleTimeString();
    console.log(`[${timestamp}] ${message}`, data || '');
  }
};

const elements = {
  searchInput: document.getElementById('column-search'),
  suggestions: null, // Will be created dynamically
  datalist: document.getElementById('column-options'),
  direction: document.getElementById('analysis-direction'),
  depth: document.getElementById('max-depth'),
  runButton: document.getElementById('run-analysis'),
  selectedColumn: document.getElementById('selected-column'),
  focusColumnsSection: document.getElementById('focus-columns'),
  focusColumnsList: document.getElementById('focus-columns-list'),
  impactSummary: document.getElementById('impact-summary'),
  impactFields: document.querySelectorAll('#impact-summary [data-field]'),
  errorPane: document.getElementById('error-pane'),
  detailsPane: document.getElementById('details-content'),
  graph: d3.select('#lineage-graph'),
};

// Create suggestions element dynamically
const createSuggestionsElement = () => {
  if (elements.suggestions) return;
  
  if (!elements.searchInput) {
    debug.log('Cannot create suggestions element - search input not found');
    return;
  }
  
  const searchWrapper = elements.searchInput.closest('.search-wrapper');
  if (!searchWrapper) {
    debug.log('Search wrapper not found');
    return;
  }
  
  const suggestionsEl = document.createElement('ul');
  suggestionsEl.id = 'search-suggestions';
  suggestionsEl.className = 'suggestions hidden';
  
  // Insert after search input within the wrapper
  searchWrapper.appendChild(suggestionsEl);
  
  elements.suggestions = suggestionsEl;
  debug.log('Created suggestions element');
};

// Validate required elements
const validateElements = () => {
  const required = ['searchInput'];
  const missing = required.filter(key => !elements[key]);
  
  if (missing.length > 0) {
    console.error('Missing required DOM elements:', missing);
    if (elements.errorPane) {
      elements.errorPane.textContent = `Missing required elements: ${missing.join(', ')}`;
      elements.errorPane.classList.remove('hidden');
    }
    return false;
  }
  
  // Create suggestions element if missing
  createSuggestionsElement();
  
  return true;
};

const state = {
  selected: null,
  suggestions: [],
  graphData: null,
  highlighted: null,
  cachedTableColumns: new Map(),
};

const normalizeToken = (token) => (token && token.trim() ? token.trim().toLowerCase() : null);

const buildTableLabel = (database, schema, table) => {
  const parts = [database, schema, table].filter((part) => part && part.trim());
  return parts.join('.') || table || '';
};

const composeFqn = ({ database, schema, table, column }) => {
  const safe = (value) => (value && value.trim() ? value.trim().toLowerCase() : '*');
  if (!table || !column) {
    throw new Error('Table and column are required to compose a column FQN');
  }
  return [safe(database), safe(schema), safe(table), safe(column)].join('.');
};

const buildTableKey = ({ database, schema, table }) => [
  (database && database.trim().toLowerCase()) || '*',
  (schema && schema.trim().toLowerCase()) || '*',
  table.trim().toLowerCase(),
].join('.');

const clearError = () => {
  if (elements.errorPane) {
    elements.errorPane.classList.add('hidden');
    elements.errorPane.textContent = '';
  }
};

const showError = (message) => {
  debug.log('Error:', message);
  if (elements.errorPane) {
    elements.errorPane.textContent = message;
    elements.errorPane.classList.remove('hidden');
  } else {
    console.error('Error (no error pane):', message);
  }
};

const renderDetails = (content) => {
  if (elements.detailsPane) {
    elements.detailsPane.innerHTML = content;
  }
};

const updateFocusColumnsList = (columns) => {
  if (!elements.focusColumnsSection || !elements.focusColumnsList) return;
  
  if (!columns || !columns.length) {
    elements.focusColumnsSection.classList.add('hidden');
    elements.focusColumnsList.innerHTML = '';
    return;
  }
  const fragment = document.createDocumentFragment();
  columns.forEach((column) => {
    const li = document.createElement('li');
    li.textContent = column;
    fragment.appendChild(li);
  });
  elements.focusColumnsList.replaceChildren(fragment);
  elements.focusColumnsSection.classList.remove('hidden');
};

const clearSuggestions = () => {
  debug.log('Clearing suggestions');
  
  if (elements.suggestions) {
    elements.suggestions.innerHTML = '';
    elements.suggestions.classList.add('hidden');
  }
  
  state.suggestions = [];
  
  if (elements.datalist) {
    elements.datalist.innerHTML = '';
  }
};

const formatDisplayName = ({ database, schema, table, column }) => {
  const parts = [database, schema, table, column].filter((part) => part && part.trim());
  return parts.join('.');
};

const parseInputFqn = (value) => {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed.length) return null;

  const tableOnly = /\.\*$/.test(trimmed);
  const sanitized = tableOnly ? trimmed.replace(/\.\*$/, '') : trimmed;
  const tokens = sanitized
    .split('.')
    .map((part) => part.trim())
    .filter((part) => part.length);

  if (!tokens.length) return null;

  let database = null;
  let schema = null;
  let table = null;
  let column = null;

  if (tokens.length >= 4) {
    [database, schema, table, column] = tokens.slice(-4);
  } else if (tokens.length === 3) {
    if (tableOnly) {
      [database, schema, table] = tokens;
    } else {
      [schema, table, column] = tokens;
    }
  } else if (tokens.length === 2) {
    if (tableOnly) {
      [schema, table] = tokens;
    } else {
      [table, column] = tokens;
    }
  } else if (tokens.length === 1) {
    if (tableOnly) {
      table = tokens[0];
    } else {
      column = tokens[0]; // Assume single token is a column name
    }
  }

  if (!table && !column) {
    return null;
  }

  const node = {
    database: normalizeToken(database),
    schema: normalizeToken(schema),
    table: normalizeToken(table),
    column: tableOnly ? null : normalizeToken(column),
  };

  if (!tableOnly && !node.column) {
    return null;
  }

  const label = tableOnly
    ? buildTableLabel(node.database, node.schema, table)
    : formatDisplayName({ ...node });

  return {
    kind: tableOnly ? 'table' : 'column',
    label,
    node,
    fqn: tableOnly ? label : composeFqn(node),
  };
};

const debounce = (fn, delay = 250) => {
  let timeout;
  return (...args) => {
    clearTimeout(timeout);
    timeout = setTimeout(() => fn(...args), delay);
  };
};

const renderSuggestions = (items) => {
  debug.log('Rendering suggestions', { count: items.length, items: items.slice(0, 3) });
  
  if (!elements.suggestions) {
    debug.log('No suggestions element found, creating one');
    createSuggestionsElement();
    if (!elements.suggestions) {
      debug.log('Failed to create suggestions element');
      return;
    }
  }

  elements.suggestions.innerHTML = '';
  if (elements.datalist) {
    elements.datalist.innerHTML = '';
  }
  
  if (!items || !items.length) {
    clearSuggestions();
    return;
  }
  
  const fragment = document.createDocumentFragment();
  const optionFragment = document.createDocumentFragment();
  
  items.forEach((item) => {
    const li = document.createElement('li');
    li.className = 'suggestion-item';
    
    const label = item.kind === 'table'
      ? buildTableLabel(item.database, item.schema, item.table)
      : formatDisplayName({
          database: item.database,
          schema: item.schema,
          table: item.table,
          column: item.column,
        });
    
    li.innerHTML = `
      <span class="suggestion-label">${label}</span>
      <span class="meta">${item.kind}</span>
    `;
    
    li.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      debug.log('Suggestion clicked', { label, item });
      selectSuggestion(item);
      clearSuggestions();
    });
    
    // Add hover effects
    li.addEventListener('mouseenter', () => {
      // Remove highlight from other items
      const highlighted = elements.suggestions.querySelector('.highlighted');
      if (highlighted) highlighted.classList.remove('highlighted');
      li.classList.add('highlighted');
    });
    
    li.addEventListener('mouseleave', () => {
      li.classList.remove('highlighted');
    });
    
    fragment.appendChild(li);
    
    if (elements.datalist) {
      const option = document.createElement('option');
      option.value = label;
      option.dataset.kind = item.kind;
      optionFragment.appendChild(option);
    }
  });
  
  elements.suggestions.appendChild(fragment);
  elements.suggestions.classList.remove('hidden');
  
  if (elements.datalist) {
    elements.datalist.appendChild(optionFragment);
  }
  
  state.suggestions = items;
  debug.log('Suggestions rendered successfully', { count: items.length });
};

const fetchSuggestions = debounce(async (query) => {
  debug.log('Fetching suggestions', { query, queryLength: query?.length });
  
  if (!query || query.length < 2) {
    debug.log('Query too short, clearing suggestions');
    clearSuggestions();
    return;
  }
  
  try {
    const params = new URLSearchParams({ query, limit: '15' });
    const url = `${API_BASE}/catalog/suggest?${params.toString()}`;
    debug.log('Fetching from URL', url);
    
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 10000); // 10 second timeout
    
    const response = await fetch(url, {
      method: 'GET',
      headers: {
        'Accept': 'application/json',
        'Content-Type': 'application/json'
      },
      signal: controller.signal
    });
    
    clearTimeout(timeoutId);
    
    debug.log('Fetch response', { 
      ok: response.ok, 
      status: response.status, 
      statusText: response.statusText,
      contentType: response.headers.get('content-type')
    });
    
    if (!response.ok) {
      const errorText = await response.text().catch(() => 'Unknown error');
      throw new Error(`HTTP ${response.status}: ${response.statusText} - ${errorText}`);
    }
    
    const contentType = response.headers.get('content-type');
    if (!contentType || !contentType.includes('application/json')) {
      throw new Error(`Expected JSON response, got ${contentType}`);
    }
    
    const data = await response.json();
    debug.log('Fetch response data', { 
      isArray: Array.isArray(data),
      length: Array.isArray(data) ? data.length : 'N/A',
      sample: Array.isArray(data) ? data.slice(0, 2) : data
    });
    
    if (!Array.isArray(data)) {
      throw new Error('API response is not an array');
    }
    
    // Validate data structure
    const validItems = data.filter(item => {
      if (!item || typeof item !== 'object') return false;
      if (!item.kind || !['table', 'column'].includes(item.kind)) return false;
      if (!item.table) return false;
      if (item.kind === 'column' && !item.column) return false;
      return true;
    });
    
    debug.log('Valid suggestions filtered', { 
      original: data.length, 
      valid: validItems.length 
    });
    
    renderSuggestions(validItems);
    
  } catch (error) {
    debug.log('Fetch error', { 
      name: error.name, 
      message: error.message,
      stack: error.stack
    });
    
    if (error.name === 'AbortError') {
      showError('Request timeout - please try again');
    } else if (error.name === 'TypeError' && error.message.includes('fetch')) {
      showError('Network error - check your connection and API server');
    } else {
      showError(`Search failed: ${error.message}`);
    }
    
    clearSuggestions();
  }
}, 300); // Slightly longer debounce for better UX

const selectSuggestion = (item) => {
  debug.log('Selecting suggestion', item);
  
  const selection = {
    kind: item.kind,
    node: {
      database: normalizeToken(item.database),
      schema: normalizeToken(item.schema),
      table: normalizeToken(item.table),
      column: item.kind === 'column' ? normalizeToken(item.column) : null,
    },
  };
  
  const label = item.kind === 'table'
    ? buildTableLabel(item.database, item.schema, item.table)
    : formatDisplayName({
        database: item.database,
        schema: item.schema,
        table: item.table,
        column: item.column,
      });
  
  selection.label = label;
  selection.fqn = item.kind === 'column' && item.fqn ? item.fqn : label;

  state.selected = selection;
  
  if (elements.searchInput) {
    elements.searchInput.value = label;
  }
  
  if (elements.selectedColumn) {
    elements.selectedColumn.textContent = label || '—';
  }
  
  updateFocusColumnsList(
    selection.kind === 'column' && selection.node.column ? [selection.node.column] : []
  );
  
  clearError();
  debug.log('Selection updated', { selection });
};

const dedupeEdges = (edges) => {
  const map = new Map();
  edges.forEach((edge) => {
    const key = [
      edge.pipeline_name || '',
      composeFqn(edge.source),
      composeFqn(edge.target),
      edge.transformation || '',
      edge.condition || '',
    ].join('|');
    if (!map.has(key)) {
      map.set(key, edge);
    }
  });
  return Array.from(map.values());
};

const fetchLineage = async (endpoint, node, depth) => {
  const params = new URLSearchParams({
    table: node.table,
    column: node.column,
    max_depth: String(depth),
  });
  if (node.database) params.append('database', node.database);
  if (node.schema) params.append('schema', node.schema);
  
  const response = await fetch(`${API_BASE}${endpoint}?${params}`);
  if (!response.ok) {
    const detail = await response.json().catch(() => ({}));
    throw new Error(detail.detail || `Failed to fetch ${endpoint}`);
  }
  return response.json();
};

const fetchTableColumns = async (selection) => {
  debug.log('Fetching table columns', { selection });
  
  const tableKey = buildTableKey(selection.node);
  if (state.cachedTableColumns.has(tableKey)) {
    debug.log('Using cached table columns', { tableKey });
    return state.cachedTableColumns.get(tableKey);
  }
  
  const params = new URLSearchParams({ table: selection.node.table });
  if (selection.node.database) params.append('database', selection.node.database);
  if (selection.node.schema) params.append('schema', selection.node.schema);
  
  const url = `${API_BASE}/catalog/table-columns?${params.toString()}`;
  debug.log('Fetching table columns from URL', url);
  
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 10000);
    
    const response = await fetch(url, {
      method: 'GET',
      headers: {
        'Accept': 'application/json',
        'Content-Type': 'application/json'
      },
      signal: controller.signal
    });
    
    clearTimeout(timeoutId);
    
    debug.log('Table columns response', { 
      ok: response.ok, 
      status: response.status, 
      statusText: response.statusText,
      contentType: response.headers.get('content-type')
    });
    
    if (!response.ok) {
      let errorDetail;
      try {
        const errorData = await response.json();
        errorDetail = errorData.detail || errorData.message || `HTTP ${response.status}: ${response.statusText}`;
        debug.log('Table columns error response', errorData);
      } catch (parseError) {
        const errorText = await response.text().catch(() => 'Unknown error');
        errorDetail = `HTTP ${response.status}: ${response.statusText} - ${errorText}`;
        debug.log('Table columns error (non-JSON)', errorText);
      }
      throw new Error(`Unable to load table columns: ${errorDetail}`);
    }
    
    const contentType = response.headers.get('content-type');
    if (!contentType || !contentType.includes('application/json')) {
      throw new Error(`Expected JSON response for table columns, got ${contentType}`);
    }
    
    const data = await response.json();
    debug.log('Table columns data received', { 
      hasColumns: !!data.columns,
      columnsType: typeof data.columns,
      columnsLength: Array.isArray(data.columns) ? data.columns.length : 'N/A',
      sampleColumns: Array.isArray(data.columns) ? data.columns.slice(0, 3) : data.columns,
      fullResponse: data
    });
    
    if (!data.columns) {
      throw new Error('API response missing columns array');
    }
    
    if (!Array.isArray(data.columns)) {
      throw new Error(`Expected columns to be an array, got ${typeof data.columns}`);
    }
    
    const columns = Array.from(new Set(
      data.columns
        .map((column) => (column ?? '').toString().trim())
        .filter(Boolean)
    ));
    
    debug.log('Processed table columns', { 
      originalCount: data.columns.length,
      processedCount: columns.length,
      columns: columns.slice(0, 5)
    });
    
    if (columns.length === 0) {
      throw new Error('No valid columns found in table');
    }
    
    state.cachedTableColumns.set(tableKey, columns);
    return columns;
    
  } catch (error) {
    debug.log('Table columns fetch error', { 
      name: error.name, 
      message: error.message,
      stack: error.stack
    });
    
    if (error.name === 'AbortError') {
      throw new Error('Request timeout while loading table columns');
    } else if (error.name === 'TypeError' && error.message.includes('fetch')) {
      throw new Error('Network error while loading table columns - check API server connection');
    } else {
      throw error; // Re-throw with original message
    }
  }
};

const fetchColumnLineage = async (node, depth, includeUpstream, includeDownstream) => {
  const upstreamPromise = includeUpstream ? fetchLineage('/lineage/upstream', node, depth) : Promise.resolve([]);
  const downstreamPromise = includeDownstream ? fetchLineage('/lineage/downstream', node, depth) : Promise.resolve([]);
  return Promise.all([upstreamPromise, downstreamPromise]);
};

const aggregateLineageForColumns = async (selection, columns, depth, includeUpstream, includeDownstream) => {
  const upstreamEdges = [];
  const downstreamEdges = [];

  for (const column of columns) {
    const node = {
      database: selection.node.database,
      schema: selection.node.schema,
      table: selection.node.table,
      column: normalizeToken(column),
    };

    if (!node.column) continue;

    // eslint-disable-next-line no-await-in-loop
    const [upstream, downstream] = await fetchColumnLineage(node, depth, includeUpstream, includeDownstream);
    if (includeUpstream && upstream?.length) upstreamEdges.push(...upstream);
    if (includeDownstream && downstream?.length) downstreamEdges.push(...downstream);
  }

  return {
    upstream: dedupeEdges(upstreamEdges),
    downstream: dedupeEdges(downstreamEdges),
  };
};

const computeSummary = (edges, focusFqn) => {
  const pipelineSet = new Set();
  const tableSet = new Set();
  const columnSet = new Set();

  edges.forEach((edge) => {
    const nodes = [edge.source, edge.target];
    nodes.forEach((node) => {
      const key = composeFqn(node);
      if (focusFqn && key === focusFqn) return;
      columnSet.add(key);
      const tableKey = [node.database || '', node.schema || '', node.table].join('.');
      tableSet.add(tableKey);
    });
    if (edge.pipeline_name) {
      pipelineSet.add(edge.pipeline_name);
    }
  });

  return {
    pipelines: pipelineSet.size,
    tables: tableSet.size,
    columns: columnSet.size,
  };
};

const buildGraphData = (context, upstreamEdges, downstreamEdges) => {
  const tables = new Map();
  const edgesMap = new Map();

  const ensureTable = (node) => {
    const key = buildTableKey(node);
    if (!tables.has(key)) {
      tables.set(key, {
        key,
        database: node.database || null,
        schema: node.schema || null,
        table: node.table,
        columnsMap: new Map(),
        columns: [],
        level: 0,
        type: 'intermediate',
        edgeKeys: new Set(),
      });
    }
    return tables.get(key);
  };

  const ensureColumn = (table, columnName) => {
    if (!columnName) {
      columnName = '(unknown)';
    }
    const key = `${table.key}::${columnName}`;
    if (!table.columnsMap.has(key)) {
      table.columnsMap.set(key, {
        key,
        name: columnName,
        tableKey: table.key,
        isFocus: false,
        incomingKeys: new Set(),
        outgoingKeys: new Set(),
      });
    }
    return table.columnsMap.get(key);
  };

  const updateLevels = (table, candidate, chooseMax = false) => {
    if (table.level === undefined) {
      table.level = candidate;
      return;
    }
    if (chooseMax) {
      table.level = Math.max(table.level, candidate);
    } else {
      table.level = Math.min(table.level, candidate);
    }
  };

  const registerEdge = (edge, direction) => {
    if (!edge.source?.table || !edge.target?.table || !edge.source?.column || !edge.target?.column) {
      return;
    }
    const sourceTable = ensureTable(edge.source);
    const targetTable = ensureTable(edge.target);
    const sourceColumn = ensureColumn(sourceTable, edge.source.column);
    const targetColumn = ensureColumn(targetTable, edge.target.column);

    if (direction === 'upstream') {
      updateLevels(sourceTable, -edge.depth, false);
      updateLevels(targetTable, -(edge.depth - 1), false);
    } else {
      updateLevels(sourceTable, Math.max(edge.depth - 1, 0), true);
      updateLevels(targetTable, edge.depth, true);
    }

    const key = [
      edge.pipeline_name || '',
      composeFqn(edge.source),
      composeFqn(edge.target),
      edge.transformation || '',
      edge.condition || '',
    ].join('|');

    const record = {
      key,
      direction,
      sourceTableKey: sourceTable.key,
      sourceColumnKey: sourceColumn.key,
      targetTableKey: targetTable.key,
      targetColumnKey: targetColumn.key,
      pipeline: edge.pipeline_name,
      transformation: edge.transformation,
      condition: edge.condition,
      raw: edge,
    };

    sourceColumn.outgoingKeys.add(key);
    targetColumn.incomingKeys.add(key);
    sourceTable.edgeKeys.add(key);
    targetTable.edgeKeys.add(key);

    edgesMap.set(key, record);
  };

  upstreamEdges.forEach((edge) => registerEdge(edge, 'upstream'));
  downstreamEdges.forEach((edge) => registerEdge(edge, 'downstream'));

  const focusTableKey = buildTableKey(context.selection.node);
  if (!tables.has(focusTableKey)) {
    ensureTable(context.selection.node);
  }
  const focusTable = tables.get(focusTableKey);
  focusTable.level = 0;
  focusTable.type = 'focus';

  (context.focusColumns || []).forEach((columnName) => {
    const column = ensureColumn(focusTable, columnName);
    column.isFocus = true;
  });

  tables.forEach((table) => {
    if (table.columnsMap.size === 0 && table === focusTable && context.focusColumns?.length) {
      context.focusColumns.forEach((columnName) => {
        const column = ensureColumn(table, columnName);
        column.isFocus = true;
      });
    }
    table.columns = Array.from(table.columnsMap.values()).sort((a, b) => a.name.localeCompare(b.name));
    if (table !== focusTable) {
      table.type = table.level < 0 ? 'source' : 'target';
    }
  });

  return {
    tables: Array.from(tables.values()),
    edges: Array.from(edgesMap.values()),
    focus: {
      tableKey: focusTableKey,
      selectionKind: context.selection.kind,
      focusColumns: context.focusColumns || [],
    },
  };
};

const drawGraph = (graphData) => {
  const svg = elements.graph;
  svg.selectAll('*').remove();

  const width = Math.max(svg.node()?.clientWidth || 0, 1280);
  const margin = { top: 80, right: 160, bottom: 80, left: 160 };
  const cardWidth = 240;
  const headerHeight = 36;
  const rowHeight = 24;
  const columnPadding = 14;
  const tableSpacing = 48;
  const laneSpacing = 320;

  const levels = Array.from(new Set(graphData.tables.map((table) => table.level || 0))).sort((a, b) => a - b);
  if (!levels.includes(0)) {
    levels.push(0);
    levels.sort((a, b) => a - b);
  }
  const levelIndex = new Map(levels.map((level, index) => [level, index]));
  const zeroIndex = levelIndex.get(0) ?? 0;

  const lanePositions = new Map();
  levels.forEach((level) => {
    const index = levelIndex.get(level);
    const offset = (index - zeroIndex) * laneSpacing;
    lanePositions.set(level, width / 2 + offset);
  });

  const tableLookup = new Map();
  const columnLookup = new Map();
  let computedHeight = margin.top + margin.bottom;

  levels.forEach((level) => {
    const laneTables = graphData.tables
      .filter((table) => table.level === level)
      .sort((a, b) => a.table.localeCompare(b.table));

    let currentY = margin.top;
    laneTables.forEach((table) => {
      const columns = table.columns;
      const contentHeight = headerHeight + columnPadding * 2 + Math.max(columns.length, 1) * rowHeight;
      const tableHeight = Math.max(contentHeight, 110);

      table.width = cardWidth;
      table.height = tableHeight;
      table.x = lanePositions.get(level) - cardWidth / 2;
      table.y = currentY;

      columns.forEach((column, index) => {
        column.localY = columnPadding + index * rowHeight + rowHeight / 2;
        column.centerY = table.y + headerHeight + column.localY;
        column.leftX = table.x;
        column.rightX = table.x + cardWidth;
        column.table = table;
        columnLookup.set(column.key, column);
      });

      tableLookup.set(table.key, table);
      currentY += tableHeight + tableSpacing;
    });

    computedHeight = Math.max(computedHeight, currentY + margin.bottom);
  });

  const totalHeight = Math.max(computedHeight, 720);
  svg.attr('viewBox', `0 0 ${width} ${totalHeight}`);
  svg.attr('width', width);
  svg.attr('height', totalHeight);

  const zoomLayer = svg.append('g').attr('class', 'zoom-layer');
  zoomLayer
    .append('rect')
    .attr('class', 'interaction-surface')
    .attr('width', width)
    .attr('height', totalHeight)
    .attr('fill', 'transparent');

  const content = zoomLayer.append('g').attr('class', 'graph-content');

  svg.call(
    d3.zoom()
      .scaleExtent([0.5, 3])
      .on('zoom', (event) => {
        content.attr('transform', event.transform);
      }),
  );

  const defs = content.append('defs');
  defs
    .append('marker')
    .attr('id', 'arrowhead')
    .attr('viewBox', '0 -5 10 10')
    .attr('refX', 12)
    .attr('refY', 0)
    .attr('markerWidth', 6)
    .attr('markerHeight', 6)
    .attr('orient', 'auto')
    .append('path')
    .attr('d', 'M0,-5L10,0L0,5')
    .attr('fill', 'rgba(148, 163, 184, 0.65)');

  const columnPosition = (columnKey, fallbackTable) => {
    const column = columnLookup.get(columnKey);
    if (column) {
      return {
        leftX: column.leftX,
        rightX: column.rightX,
        y: column.centerY,
      };
    }
    const table = fallbackTable || null;
    if (!table) return { leftX: 0, rightX: 0, y: 0 };
    return {
      leftX: table.x,
      rightX: table.x + table.width,
      y: table.y + table.height / 2,
    };
  };

  const edgeSelection = content
    .append('g')
    .attr('class', 'links')
    .selectAll('path')
    .data(graphData.edges)
    .enter()
    .append('path')
    .attr('class', 'link')
    .attr('data-key', (edge) => edge.key)
    .attr('d', (edge) => {
      const sourceTable = tableLookup.get(edge.sourceTableKey);
      const targetTable = tableLookup.get(edge.targetTableKey);
      if (!sourceTable || !targetTable) return '';
      const sourcePos = columnPosition(edge.sourceColumnKey, sourceTable);
      const targetPos = columnPosition(edge.targetColumnKey, targetTable);
      const startX = sourcePos.rightX;
      const startY = sourcePos.y;
      const endX = targetPos.leftX;
      const endY = targetPos.y;
      const midX = (startX + endX) / 2;
      return `M${startX},${startY} C${midX},${startY} ${midX},${endY} ${endX},${endY}`;
    });

  const transformationEdges = graphData.edges.filter((edge) => edge.transformation);
  const transformationGroup = content
    .append('g')
    .attr('class', 'transformations')
    .selectAll('g')
    .data(transformationEdges)
    .enter()
    .append('g')
    .attr('transform', (edge) => {
      const sourceTable = tableLookup.get(edge.sourceTableKey);
      const targetTable = tableLookup.get(edge.targetTableKey);
      if (!sourceTable || !targetTable) return 'translate(0,0)';
      const sourcePos = columnPosition(edge.sourceColumnKey, sourceTable);
      const targetPos = columnPosition(edge.targetColumnKey, targetTable);
      const midX = (sourcePos.rightX + targetPos.leftX) / 2;
      const midY = (sourcePos.y + targetPos.y) / 2;
      return `translate(${midX}, ${midY})`;
    })
    .on('click', (event, edge) => {
      event.stopPropagation();
      const template = document.getElementById('transformation-template');
      if (template) {
        const clone = template.content.cloneNode(true);
        clone.querySelector('pre').textContent = edge.transformation;
        renderDetails('');
        elements.detailsPane.appendChild(clone);
      }
    });

  transformationGroup
    .append('rect')
    .attr('x', -16)
    .attr('y', -12)
    .attr('width', 32)
    .attr('height', 24);

  transformationGroup
    .append('text')
    .attr('text-anchor', 'middle')
    .attr('dominant-baseline', 'middle')
    .text('TX');

  const tablesGroup = content
    .append('g')
    .attr('class', 'tables')
    .selectAll('g')
    .data(graphData.tables)
    .enter()
    .append('g')
    .attr('class', (table) => `table-card ${table.type}`)
    .attr('transform', (table) => `translate(${table.x}, ${table.y})`)
    .attr('data-table-key', (table) => table.key);

  tablesGroup
    .append('rect')
    .attr('class', 'card-body')
    .attr('width', (table) => table.width)
    .attr('height', (table) => table.height);

  tablesGroup
    .append('rect')
    .attr('class', 'table-header')
    .attr('width', (table) => table.width)
    .attr('height', headerHeight);

  tablesGroup
    .append('text')
    .attr('class', 'table-title')
    .attr('x', 12)
    .attr('y', headerHeight / 2 + 4)
    .text((table) => buildTableLabel(table.database, table.schema, table.table));

  const columnsGroup = tablesGroup
    .append('g')
    .attr('class', 'columns-group')
    .selectAll('g')
    .data((table) => table.columns)
    .enter()
    .append('g')
    .attr('class', 'column-row')
    .attr('data-column-key', (column) => column.key)
    .attr('transform', (column) => `translate(0, ${headerHeight + column.localY - rowHeight / 2})`)
    .on('click', (event, column) => {
      event.stopPropagation();
      highlightColumn(column);
    });

  columnsGroup
    .append('rect')
    .attr('width', (column) => column.table.width)
    .attr('height', rowHeight);

  columnsGroup
    .append('text')
    .attr('x', 12)
    .attr('y', rowHeight / 2 + 4)
    .text((column) => column.name);

  tablesGroup.on('click', (event, table) => {
    event.stopPropagation();
    highlightTable(table);
  });

  const clearHighlights = () => {
    edgeSelection.classed('highlighted', false);
    columnsGroup.classed('focus', false);
    tablesGroup.classed('focus', false);
    state.highlighted = null;
  };

  const renderColumnDetails = (column) => {
    const table = column.table;
    const header = buildTableLabel(table.database, table.schema, table.table);
    renderDetails(`
      <div class="transformation-card">
        <h3>Column</h3>
        <p><strong>Table:</strong> ${header}</p>
        <p><strong>Column:</strong> ${column.name}</p>
      </div>
    `);
  };

  const renderTableDetails = (table) => {
    const header = buildTableLabel(table.database, table.schema, table.table);
    const list = table.columns
      .map((column) => `<li>${column.name}</li>`)
      .join('');
    renderDetails(`
      <div class="transformation-card">
        <h3>Table</h3>
        <p><strong>Name:</strong> ${header}</p>
        <p><strong>Columns:</strong></p>
        <ul>${list}</ul>
      </div>
    `);
  };

  const highlightEdges = (edgeKeys) => {
    edgeSelection.classed('highlighted', (edge) => edgeKeys.has(edge.key));
  };

  const highlightColumn = (column) => {
    const edgeKeys = new Set([
      ...Array.from(column.incomingKeys || []),
      ...Array.from(column.outgoingKeys || []),
    ]);
    highlightEdges(edgeKeys);
    columnsGroup.classed('focus', (row) => row.key === column.key);
    tablesGroup.classed('focus', (table) => table.key === column.table.key);
    state.highlighted = { type: 'column', key: column.key };
    renderColumnDetails(column);
  };

  const highlightTable = (table) => {
    const edgeKeys = new Set();
    table.columns.forEach((column) => {
      column.incomingKeys?.forEach((key) => edgeKeys.add(key));
      column.outgoingKeys?.forEach((key) => edgeKeys.add(key));
    });
    highlightEdges(edgeKeys);
    columnsGroup.classed('focus', (column) => column.table.key === table.key);
    tablesGroup.classed('focus', (candidate) => candidate.key === table.key);
    state.highlighted = { type: 'table', key: table.key };
    renderTableDetails(table);
  };

  svg.on('click', () => {
    clearHighlights();
    renderDetails('Select a column, table, or transformation to view details.');
  });

  state.graphData = {
    tables: graphData.tables,
    edges: graphData.edges,
    highlightColumn,
    highlightTable,
    clearHighlights,
  };
};

const runAnalysis = async () => {
  clearError();

  let currentSelection = state.selected;
  if (!currentSelection) {
    const parsed = parseInputFqn(elements.searchInput.value);
    if (!parsed) {
      showError('Enter a column (database.schema.table.column) or pick a suggestion.');
      if (elements.searchInput) elements.searchInput.focus();
      if (elements.selectedColumn) elements.selectedColumn.textContent = '—';
      updateFocusColumnsList([]);
      return;
    }
    currentSelection = parsed;
    state.selected = parsed;
  }

  const node = currentSelection.node;
  if (elements.selectedColumn) {
    elements.selectedColumn.textContent = currentSelection.label || '—';
  }

  const depth = Number(elements.depth?.value) || 5;
  const direction = elements.direction?.value || 'both';
  const includeUpstream = direction === 'upstream' || direction === 'both' || direction === 'impact';
  const includeDownstream = direction === 'downstream' || direction === 'both' || direction === 'impact';

  if (elements.runButton) {
    elements.runButton.disabled = true;
    elements.runButton.textContent = 'Loading...';
  }

  try {
    let upstreamEdges = [];
    let downstreamEdges = [];
    let focusColumnsForGraph = [];
    let focusColumnsForDisplay = [];

    if (currentSelection.kind === 'table') {
      const rawColumns = await fetchTableColumns(currentSelection);
      if (!rawColumns.length) {
        throw new Error('No lineage columns found for the selected table.');
      }
      if (rawColumns.length > MAX_TABLE_COLUMNS) {
        throw new Error(`The table has ${rawColumns.length} columns in lineage. Please reduce the scope (limit ${MAX_TABLE_COLUMNS}).`);
      }
      const normalizedColumns = rawColumns
        .map((column) => normalizeToken(column))
        .filter(Boolean);
      if (!normalizedColumns.length) {
        throw new Error('Unable to map table columns to lineage columns.');
      }
      focusColumnsForGraph = normalizedColumns;
      focusColumnsForDisplay = rawColumns.map((column) => (column ?? '').trim()).filter(Boolean);
      const aggregated = await aggregateLineageForColumns(
        currentSelection,
        normalizedColumns,
        depth,
        includeUpstream,
        includeDownstream,
      );
      upstreamEdges = aggregated.upstream;
      downstreamEdges = aggregated.downstream;
    } else {
      focusColumnsForGraph = node.column ? [node.column] : [];
      focusColumnsForDisplay = node.column ? [node.column] : [];
      if (includeUpstream) {
        upstreamEdges = await fetchLineage('/lineage/upstream', node, depth);
      }
      if (includeDownstream) {
        downstreamEdges = await fetchLineage('/lineage/downstream', node, depth);
      }
    }

    const allEdges = [
      ...(upstreamEdges || []),
      ...(downstreamEdges || []),
    ];

    if (!allEdges.length) {
      const graphData = buildGraphData({ selection: currentSelection, focusColumns: focusColumnsForGraph }, [], []);
      drawGraph(graphData);
      updateImpactSummary(null);
      updateFocusColumnsList(focusColumnsForDisplay);
      renderDetails('No lineage relationships found for the selected asset.');
      return;
    }

    const graphData = buildGraphData({ selection: currentSelection, focusColumns: focusColumnsForGraph }, upstreamEdges, downstreamEdges);
    drawGraph(graphData);

    if (direction === 'impact') {
      const summary = computeSummary(allEdges, currentSelection.kind === 'column' ? composeFqn(node) : null);
      updateImpactSummary(summary);
    } else {
      updateImpactSummary(null);
    }

    updateFocusColumnsList(focusColumnsForDisplay);
    renderDetails('Select a column, table, or transformation to view details.');
  } catch (error) {
    console.error(error);
    showError(error.message || 'Lineage query failed');
  } finally {
    if (elements.runButton) {
      elements.runButton.disabled = false;
      elements.runButton.textContent = 'Run';
    }
  }
};

const updateImpactSummary = (summary) => {
  if (!elements.impactSummary || !elements.impactFields) return;
  
  if (!summary) {
    elements.impactSummary.classList.add('hidden');
    elements.impactFields.forEach((span) => (span.textContent = '0'));
    return;
  }
  elements.impactSummary.classList.remove('hidden');
  elements.impactFields.forEach((span) => {
    const field = span.getAttribute('data-field');
    span.textContent = summary[field] ?? 0;
  });
};

// Enhanced keyboard navigation
const handleKeyboardNavigation = (event) => {
  if (!elements.suggestions || elements.suggestions.classList.contains('hidden')) {
    return;
  }

  const suggestions = elements.suggestions.querySelectorAll('.suggestion-item');
  if (!suggestions.length) return;

  const currentHighlighted = elements.suggestions.querySelector('.suggestion-item.highlighted');
  let currentIndex = currentHighlighted ? Array.from(suggestions).indexOf(currentHighlighted) : -1;

  switch (event.key) {
    case 'ArrowDown':
      event.preventDefault();
      if (currentHighlighted) currentHighlighted.classList.remove('highlighted');
      currentIndex = (currentIndex + 1) % suggestions.length;
      suggestions[currentIndex].classList.add('highlighted');
      suggestions[currentIndex].scrollIntoView({ block: 'nearest' });
      break;

    case 'ArrowUp':
      event.preventDefault();
      if (currentHighlighted) currentHighlighted.classList.remove('highlighted');
      currentIndex = currentIndex <= 0 ? suggestions.length - 1 : currentIndex - 1;
      suggestions[currentIndex].classList.add('highlighted');
      suggestions[currentIndex].scrollIntoView({ block: 'nearest' });
      break;

    case 'Enter':
      event.preventDefault();
      if (currentHighlighted) {
        currentHighlighted.click();
      } else if (state.suggestions.length > 0) {
        selectSuggestion(state.suggestions[0]);
        clearSuggestions();
      }
      runAnalysis();
      break;

    case 'Escape':
      event.preventDefault();
      clearSuggestions();
      if (elements.searchInput) elements.searchInput.blur();
      break;

    case 'Tab':
      if (currentHighlighted) {
        event.preventDefault();
        currentHighlighted.click();
      }
      break;
  }
};

// Initialize event listeners
const initializeEventListeners = () => {
  if (!validateElements()) return;

  // Search input events
  elements.searchInput.addEventListener('input', (event) => {
    const query = event.target.value;
    debug.log('Input event', { query });
    fetchSuggestions(query);
  });

  elements.searchInput.addEventListener('keydown', handleKeyboardNavigation);

  elements.searchInput.addEventListener('focus', () => {
    debug.log('Search input focused');
    // Re-show suggestions if there are any and input has value
    if (state.suggestions.length > 0 && elements.searchInput.value.length >= 2) {
      if (elements.suggestions) elements.suggestions.classList.remove('hidden');
    }
  });

  elements.searchInput.addEventListener('blur', (event) => {
    // Delay hiding suggestions to allow clicking on them
    setTimeout(() => {
      // Only hide if the new focused element is not within suggestions
      if (!elements.suggestions || !elements.suggestions.contains(document.activeElement)) {
        clearSuggestions();
      }
    }, 150);
  });

  elements.searchInput.addEventListener('change', (event) => {
    const value = event.target.value;
    debug.log('Input change event', { value });
    
    if (!value) {
      state.selected = null;
      if (elements.selectedColumn) elements.selectedColumn.textContent = '—';
      updateFocusColumnsList([]);
      return;
    }

    const normalizedValue = value.trim().toLowerCase();
    const match = state.suggestions.find((item) => {
      const label = item.kind === 'table'
        ? buildTableLabel(item.database, item.schema, item.table)
        : formatDisplayName({
            database: item.database,
            schema: item.schema,
            table: item.table,
            column: item.column,
          });
      return label.toLowerCase() === normalizedValue;
    });

    if (match) {
      selectSuggestion(match);
    } else {
      // Try to parse the input as FQN
      const parsed = parseInputFqn(value);
      if (parsed) {
        state.selected = parsed;
        if (elements.selectedColumn) {
          elements.selectedColumn.textContent = parsed.label || '—';
        }
      } else {
        state.selected = null;
      }
    }
  });

  // Run button event
  if (elements.runButton) {
    elements.runButton.addEventListener('click', () => {
      debug.log('Run button clicked');
      runAnalysis();
    });
  }

  // Global click handler to close suggestions
  document.addEventListener('click', (event) => {
    if (elements.suggestions && 
        !elements.suggestions.contains(event.target) && 
        event.target !== elements.searchInput &&
        !elements.searchInput.contains(event.target)) {
      clearSuggestions();
    }
  });

  // Handle form submission
  const form = elements.searchInput.closest('form');
  if (form) {
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      runAnalysis();
    });
  }

  debug.log('Event listeners initialized');
};

// Initialize the application
const initialize = () => {
  debug.log('Initializing application', { 
    API_BASE,
    elementsFound: Object.keys(elements).filter(key => elements[key]).length
  });

  // Validate and create required elements
  if (!validateElements()) {
    console.error('Failed to initialize - missing required elements');
    return;
  }

  // Initialize default state
  if (elements.selectedColumn) {
    elements.selectedColumn.textContent = '—';
  }
  
  renderDetails('Select a column, table, or transformation to view details.');
  updateFocusColumnsList([]);
  updateImpactSummary(null);

  // Set up event listeners
  initializeEventListeners();

  debug.log('Application initialized successfully');
};

// Start the application when DOM is ready
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initialize);
} else {
  initialize();
}