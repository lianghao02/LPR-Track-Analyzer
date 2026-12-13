/* 車行軌跡手帳 — 主控互動與資料流協調 */
(function () {
    'use strict';

    const Parser = window.LPRParser;
    const Analyzer = window.LPRAnalyzer;
    const escapeHtml = window.LPRMap.escapeHtml;
    const PREF_KEY = 'lpr_notebook_prefs_v1';
    const RECORDS_PAGE_SIZE = 200;

    const Report = window.LPRReport;
    const ALL_DAY = '00:00,23:59';
    const state = {
        defaultTime: ALL_DAY,
        importMerges: [],
        burstMerges: [],
        fileNames: [],
        allRecords: [],
        colorMap: new Map(),
        isImporting: false,

        // 步驟 1：時段條件（24H 起訖 OR 自選任意多小時）
        startTime: '00:00',
        endTime: '23:59',
        selectedHours: new Set(),
        hourMultiMode: false,

        // 步驟 2：日期場次條件
        selectedDays: new Set(),
        dayStripExpanded: false,

        // 輔助條件與偏好設定
        keyword: '',
        enableDedup: true,
        dedupSeconds: 15,
        excludedPlates: new Set(),

        coTimeMin: 10,
        coDistMeter: 100,
        coMinCars: 2,

        activeTab: 'vehicles',
        selectedPlates: new Set(),
        vehicleSort: 'count',
        hotspotSort: 'vehicles',
        recordsLimit: RECORDS_PAGE_SIZE,
        showTrack: true,
        showHotspotSize: true,
        softTiles: true,
        basemap: 'paper',

        // 匯入統計（可逐層核對總讀入列 → 無效列 / 匯入重複列 → 分析用列）
        importStats: {
            totalRead: 0,
            skipped: 0,
            importDuplicates: 0
        },

        // 計算快取
        timeMatchedCount: 0,
        dayBuckets: [],
        vehicleRecords: [],
        filteredRecords: [],
        dedupRemoved: 0,
        dedupNameOnlyRemoved: 0,
        hourlyStats: [],
        allPlateCounts: new Map(),
        vehicleSummaries: [],
        scopedVehicleSummaries: [],
        lastScopeOpts: null,
        hotspots: [],
        cooccurrences: [],
        cooccurPairs: []
    };

    const $ = (id) => document.getElementById(id);
    const els = {
        fileInput: $('fileInput'),
        appendFileInput: $('appendFileInput'),
        btnAppendLabel: $('btnAppendLabel'),
        btnExport: $('btnExport'),
        btnMobileToggleView: $('btnMobileToggleView'),
        headerStats: $('headerStats'),
        dropOverlay: $('dropOverlay'),
        loadingOverlay: $('loadingOverlay'),
        loadingTitle: $('loadingTitle'),
        loadingDesc: $('loadingDesc'),
        workspace: $('workspace'),
        btnCollapsePane: $('btnCollapsePane'),
        emptyStage: $('emptyStage'),

        startHour: $('startHour'),
        startMin: $('startMin'),
        endHour: $('endHour'),
        endMin: $('endMin'),
        customHoursBadge: $('customHoursBadge'),
        overnightBadge: $('overnightBadge'),

        hourlyChart: $('hourlyChart'),
        chartHoverInfo: $('chartHoverInfo'),
        btnHourMultiToggle: $('btnHourMultiToggle'),

        dayStrip: $('dayStrip'),
        dayStripHint: $('dayStripHint'),
        btnToggleDayWrap: $('btnToggleDayWrap'),
        dayChips: $('dayChips'),

        searchInputWrap: $('searchInputWrap'),
        keywordInput: $('keywordInput'),
        btnClearKeyword: $('btnClearKeyword'),
        plateSuggestPopover: $('plateSuggestPopover'),
        btnToggleAdvanced: $('btnToggleAdvanced'),
        advActiveDot: $('advActiveDot'),
        advancedDrawer: $('advancedDrawer'),
        chkDedup: $('chkDedup'),
        dedupSeconds: $('dedupSeconds'),
        dedupSavedInfo: $('dedupSavedInfo'),
        selectedPlatesBar: $('selectedPlatesBar'),
        selectedPlatesLabel: $('selectedPlatesLabel'),
        selectedPlatesChips: $('selectedPlatesChips'),
        btnClearSelectedBar: $('btnClearSelectedBar'),
        excludedBar: $('excludedBar'),
        excludedChips: $('excludedChips'),
        btnRestoreAllExcluded: $('btnRestoreAllExcluded'),

        badgeVehicles: $('badgeVehicles'),
        badgeHotspots: $('badgeHotspots'),
        badgeCooccur: $('badgeCooccur'),
        badgeRecords: $('badgeRecords'),

        vehicleSort: $('vehicleSort'),
        btnSelectAllVehicles: $('btnSelectAllVehicles'),
        btnClearVehicleSelection: $('btnClearVehicleSelection'),
        vehicleList: $('vehicleList'),

        hotspotSort: $('hotspotSort'),
        hotspotList: $('hotspotList'),

        coTimeMin: $('coTimeMin'),
        coDistMeter: $('coDistMeter'),
        coMinCars: $('coMinCars'),
        cooccurPairsBox: $('cooccurPairsBox'),
        cooccurList: $('cooccurList'),

        recordsScopeHint: $('recordsScopeHint'),
        recordsCountNote: $('recordsCountNote'),
        recordsList: $('recordsList'),

        mapSummaryText: $('mapSummaryText'),
        chkShowTrack: $('chkShowTrack'),
        chkHotspotSize: $('chkHotspotSize'),
        chkSoftTiles: $('chkSoftTiles'),
        basemapSelect: $('basemapSelect'),
        btnFitBounds: $('btnFitBounds'),
        mapLayersWrap: $('mapLayersWrap'),
        btnToggleLayers: $('btnToggleLayers'),
        mapLayersPopover: $('mapLayersPopover'),
        offlineBanner: $('offlineBanner'),
        btnRetryTiles: $('btnRetryTiles'),
        mapLegend: $('mapLegend'),
        leftFilterSummary: $('leftFilterSummary'),
        leftFilterSummaryText: $('leftFilterSummaryText'),
        leftFilterSummaryAction: $('leftFilterSummaryAction'),
        timelineDock: $('timelineDock'),
        dockCollapsedBar: $('dockCollapsedBar'),
        dockSummaryText: $('dockSummaryText'),
        btnToggleDock: $('btnToggleDock'),
        toast: $('toast')
    };

    let toastTimer = null;
    function showToast(msg) {
        els.toast.textContent = msg;
        els.toast.classList.add('show');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => els.toast.classList.remove('show'), 2400);
    }

    function pad2(n) {
        return String(n).padStart(2, '0');
    }

    /**
     * 依 ISO 日期鍵與跨夜模式產出顯示標籤，讓目前 0 筆的已選日期也能保留與顯示
     */
    function formatDayBucketMeta(dayKey, isOvernight) {
        const m = String(dayKey || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
        if (!m) {
            return {
                key: String(dayKey || ''),
                shortLabel: String(dayKey || ''),
                fullLabel: String(dayKey || ''),
                isOvernight: Boolean(isOvernight)
            };
        }
        const rocYear = parseInt(m[1], 10) - 1911;
        const mm = m[2];
        const dd = m[3];
        return {
            key: dayKey,
            shortLabel: isOvernight ? `${mm}/${dd}夜` : `${mm}/${dd}`,
            fullLabel: isOvernight ? `${rocYear}/${mm}/${dd} 晚間起` : `${rocYear}/${mm}/${dd}`,
            isOvernight: Boolean(isOvernight)
        };
    }

    let kwTimer = null;
    function flushPendingKeywordFilter() {
        const inputVal = els.keywordInput ? els.keywordInput.value : state.keyword;
        const hasPending = kwTimer !== null || inputVal !== state.keyword;
        if (kwTimer !== null) {
            clearTimeout(kwTimer);
            kwTimer = null;
        }
        if (hasPending) {
            state.keyword = inputVal;
            if (els.btnClearKeyword) {
                els.btnClearKeyword.classList.toggle('hidden', !state.keyword);
            }
            recomputeAndRender({ autoFitMap: false });
        }
    }

    /* ========================
       介面偏好記憶（僅存操作偏好，絕不存任何車號、檔名或座標）
       ======================== */
    function loadPreferences() {
        try {
            const raw = localStorage.getItem(PREF_KEY);
            if (!raw) return;
            const p = JSON.parse(raw);
            if (typeof p.defaultTime === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d,(?:[01]\d|2[0-3]):[0-5]\d$/.test(p.defaultTime)) {
                state.defaultTime = p.defaultTime;
                [state.startTime, state.endTime] = p.defaultTime.split(',');
            }
            if (typeof p.enableDedup === 'boolean') state.enableDedup = p.enableDedup;
            if (Number.isFinite(p.dedupSeconds)) state.dedupSeconds = Math.max(0, Math.min(600, p.dedupSeconds));
            if (Number.isFinite(p.coTimeMin)) state.coTimeMin = Math.max(1, Math.min(120, p.coTimeMin));
            if (Number.isFinite(p.coDistMeter)) state.coDistMeter = Math.max(0, Math.min(2000, p.coDistMeter));
            if (Number.isFinite(p.coMinCars)) state.coMinCars = Math.max(2, Math.min(10, p.coMinCars));
            if (typeof p.showTrack === 'boolean') state.showTrack = p.showTrack;
            if (typeof p.showHotspotSize === 'boolean') state.showHotspotSize = p.showHotspotSize;
            if (typeof p.softTiles === 'boolean') state.softTiles = p.softTiles;
            if (['nlsc', 'osm', 'paper'].includes(p.basemap)) state.basemap = p.basemap;
            if (['count', 'days', 'places', 'plate'].includes(p.vehicleSort)) state.vehicleSort = p.vehicleSort;
            if (['vehicles', 'count', 'days'].includes(p.hotspotSort)) state.hotspotSort = p.hotspotSort;
        } catch (_err) {}
    }

    function savePreferences() {
        try {
            localStorage.setItem(PREF_KEY, JSON.stringify({
                defaultTime: state.defaultTime,
                enableDedup: state.enableDedup,
                dedupSeconds: state.dedupSeconds,
                coTimeMin: state.coTimeMin,
                coDistMeter: state.coDistMeter,
                coMinCars: state.coMinCars,
                showTrack: state.showTrack,
                showHotspotSize: state.showHotspotSize,
                softTiles: state.softTiles,
                basemap: state.basemap,
                vehicleSort: state.vehicleSort,
                hotspotSort: state.hotspotSort
            }));
            return true;
        } catch (_err) { return false; }
    }

    function applyPreferencesToDOM() {
        els.chkDedup.checked = state.enableDedup;
        els.dedupSeconds.value = state.dedupSeconds;
        els.coTimeMin.value = state.coTimeMin;
        els.coDistMeter.value = state.coDistMeter;
        els.coMinCars.value = state.coMinCars;
        els.chkShowTrack.checked = state.showTrack;
        els.chkHotspotSize.checked = state.showHotspotSize;
        els.chkSoftTiles.checked = state.softTiles;
        els.basemapSelect.value = state.basemap;
        els.vehicleSort.value = state.vehicleSort;
        els.hotspotSort.value = state.hotspotSort;
    }

    /* ========================
       24H 時間下拉選單
       ======================== */
    function initTimeSelects() {
        const hourOpts = Array.from({ length: 24 }, (_, h) => {
            const v = pad2(h);
            return `<option value="${v}">${v}</option>`;
        }).join('');
        const minValues = Array.from({ length: 60 }, (_, i) => pad2(i));
        const minOpts = minValues.map((m) => `<option value="${m}">${m}</option>`).join('');

        els.startHour.innerHTML = hourOpts;
        els.endHour.innerHTML = hourOpts;
        els.startMin.innerHTML = minOpts;
        els.endMin.innerHTML = minOpts;
        syncTimeSelectsFromState();
    }

    function syncTimeSelectsFromState() {
        const [sh, sm] = state.startTime.split(':');
        const [eh, em] = state.endTime.split(':');
        els.startHour.value = sh;
        els.endHour.value = eh;
        els.startMin.value = sm;
        els.endMin.value = em;
    }

    function setTimeRange(range) {
        state.selectedHours.clear();
        state.hourMultiMode = false;
        els.btnHourMultiToggle.setAttribute('aria-pressed', 'false');
        els.chartHoverInfo.textContent = '右拖同日・左拉跨夜';
        [state.startTime, state.endTime] = range.split(',');
        syncTimeSelectsFromState();
    }

    function clearScope(range) {
        clearTimeout(kwTimer);
        kwTimer = null;
        state.keyword = '';
        els.keywordInput.value = '';
        els.btnClearKeyword.classList.add('hidden');
        hidePlateSuggest();
        state.selectedDays.clear();
        state.excludedPlates.clear();
        state.selectedPlates.clear();
        setTimeRange(range);
    }

    $('btnResetScope').addEventListener('click', () => {
        if (state.allRecords.length === 0) return;
        clearScope(ALL_DAY);
        state.enableDedup = false;
        state.dedupSeconds = 15;
        state.coTimeMin = 10;
        state.coDistMeter = 100;
        state.coMinCars = 2;
        applyPreferencesToDOM();
        recomputeAndRender({ autoFitMap: true });
        showToast('已恢復全天、全部車號並關閉連拍去重，匯入時合併的重複列可在資料核對查看');
    });

    $('btnSaveTime').addEventListener('click', () => {
        if (state.selectedHours.size) return;
        state.defaultTime = state.startTime + ',' + state.endTime;
        updateTimeBadges();
        showToast(savePreferences() ? '已記住新匯入報表的預設時段' : '無法寫入偏好，僅本次開啟有效');
    });

    function renderMapMode() {
        const mode = state.basemap === 'paper' ? '離線座標 · 無道路底圖' : '網路底圖 · ' + (state.basemap === 'osm' ? 'OSM' : '國土測繪');
        $('mapMode').textContent = mode + (state.showTrack && state.selectedPlates.size ? ' ｜ 連線僅示意，非實際行駛路線' : '');
    }

    function renderOverview() {
        const box = $('importOverview');
        const show = state.allRecords.length && !state.selectedPlates.size;
        box.classList.toggle('hidden', !show);
        if (!show) return;
        const { totalRead, skipped, importDuplicates } = state.importStats;
        const records = state.allRecords;
        const dates = records[0].rocDate + ' – ' + records[records.length - 1].rocDate;
        const valid = records.filter(r => r.lat !== null).length;
        const stats = [['讀入列數', totalRead], ['無效列', skipped], ['完全重複', importDuplicates], ['分析用', records.length]];
        $('overviewStats').innerHTML = '<p>' + state.fileNames.length + ' 份　' + escapeHtml(dates) +
            '　有效座標 ' + (100 * valid / records.length).toFixed(1) + '%</p><dl>' +
            stats.map(([label, n]) => '<div><dt>' + label + '</dt><dd>' + n.toLocaleString() + '</dd></div>').join('') + '</dl>';
        $('overviewScope').textContent = state.filteredRecords.length
            ? '目前符合 ' + state.filteredRecords.length.toLocaleString() + ' 筆，請從清單選車查看點位。'
            : '目前條件沒有結果。請調整搜尋、日期或時段，或按「重設條件」。';
    }

    function sourceLabel(rec) {
        return [rec.fileName, rec.sheetName, '第 ' + rec.sourceRow + ' 列'].filter(Boolean).join(' · ');
    }

    function appendMergeLog(container, label, merges) {
        const details = document.createElement('details');
        const summary = document.createElement('summary');
        summary.textContent = label + '（' + merges.length.toLocaleString() + ' 筆）';
        details.append(summary);
        const more = document.createElement('button');
        more.className = 'btn-link';
        more.textContent = '顯示更多';
        more.classList.add('hidden');
        details.append(more);
        let index = 0;
        function next() {
            const limit = Math.min(index + 50, merges.length);
            for (; index < limit; index++) {
                const { kept, duplicate, byName } = merges[index];
                const reason = byName === undefined ? '原車號、時間、來源、備註及座標相同'
                    : (duplicate.timestamp - kept.timestamp) / 1000 + ' 秒內，' +
                        (byName ? '缺座標，依同名原始備註' : '相距 ' +
                        Analyzer.haversineMeters(kept.lat, kept.lng, duplicate.lat, duplicate.lng).toFixed(1) + ' 公尺');
                const row = document.createElement('p');
                row.textContent = duplicate.rawPlate + ' · ' + duplicate.rocDateTime + ' ／ ' + reason +
                    '\n比對列　' + (byName === undefined ? kept : sourceLabel(kept)) + '\n重複列　' + sourceLabel(duplicate);
                details.insertBefore(row, more);
            }
            more.classList.toggle('hidden', index >= merges.length);
        }
        details.addEventListener('toggle', () => { if (details.open && !index) next(); });
        more.addEventListener('click', next);
        if (merges.length) container.append(details);
    }

    function openAudit() {
        flushPendingKeywordFilter();
        const body = $('auditContent');
        body.replaceChildren();
        const { totalRead, skipped, importDuplicates } = state.importStats;
        const total = state.allRecords.length;
        const count = state.filteredRecords.length;
        const n = value => value.toLocaleString();
        const overview = document.createElement('div');
        overview.className = 'audit-equations';
        overview.textContent = '讀入 ' + n(totalRead) + ' − 無效 ' + n(skipped) + ' − 重複 ' + n(importDuplicates) + ' ＝ 分析用 ' + n(total) +
            '\n符合條件 ' + n(count + state.dedupRemoved) + ' − 連拍 ' + n(state.dedupRemoved) + ' ＝ 明細 ' + n(count);
        body.append(overview);
        appendMergeLog(body, '匯入完全重複 · 所有檔案', state.importMerges);
        appendMergeLog(body, '連拍去重 · 目前條件', state.burstMerges);
        const table = document.createElement('table');
        for (const [group, key, value] of Report.auditRows(state)) {
            const row = table.insertRow();
            for (const text of [group, key, value]) row.insertCell().textContent = text;
        }
        body.append(table);
        $('auditDrawer').showModal();
        body.scrollTop = 0;
    }
    $('btnAudit').addEventListener('click', openAudit);
    $('btnOverviewAudit').addEventListener('click', openAudit);
    $('auditDrawer').addEventListener('close', () => $('auditContent').replaceChildren());

    function readTimeFromSelects() {
        setTimeRange(`${els.startHour.value}:${els.startMin.value},${els.endHour.value}:${els.endMin.value}`);
    }

    function getActiveHoursSet() {
        if (state.selectedHours.size > 0) return new Set(state.selectedHours);
        const set = new Set();
        const sMin = Analyzer.parseHHMM(state.startTime);
        const eMin = Analyzer.parseHHMM(state.endTime);
        for (let h = 0; h < 24; h++) {
            if (Analyzer.isHourInWindow(h, sMin, eMin)) set.add(h);
        }
        return set;
    }

    loadPreferences();
    applyPreferencesToDOM();

    const mapCtrl = window.LPRMap.createMapController('map', {
        initialBasemap: state.basemap,
        softTiles: state.softTiles,
        onTilesOffline() {
            state.basemap = 'paper';
            els.basemapSelect.value = 'paper';
            els.offlineBanner.classList.remove('hidden');
            renderMapMode();
        },
        onTilesOnline() {
            els.offlineBanner.classList.add('hidden');
        }
    });

    /* ========================
       檔案匯入（支援全新匯入與追加合併）
       ======================== */
    function setImportingUI(active, title, desc) {
        state.isImporting = active;
        if (els.fileInput) els.fileInput.disabled = active;
        if (els.appendFileInput) els.appendFileInput.disabled = active;
        if (els.loadingOverlay) {
            els.loadingOverlay.classList.toggle('active', active);
            els.loadingOverlay.setAttribute('aria-hidden', active ? 'false' : 'true');
        }
        if (els.loadingTitle && title !== undefined) els.loadingTitle.textContent = title;
        if (els.loadingDesc && desc !== undefined) els.loadingDesc.textContent = desc;
    }

    async function handleFiles(fileList, mode) {
        if (state.isImporting) {
            showToast('報表正在解析匯入中，請稍候完成後再操作');
            els.fileInput.value = '';
            els.appendFileInput.value = '';
            return;
        }

        const isAppend = mode === 'append' && state.allRecords.length > 0;
        const files = Array.from(fileList || []).filter((f) =>
            /\.(xlsx|xls|csv)$/i.test(f.name)
        );
        if (files.length === 0) {
            showToast('請選取 .xlsx、.xls 或 .csv 格式的車行報表');
            els.fileInput.value = '';
            els.appendFileInput.value = '';
            return;
        }

        setImportingUI(
            true,
            `${isAppend ? '正在追加解析報表' : '正在解析報表'}（第 1 / ${files.length} 檔）`,
            `目前讀取：${files[0].name}`
        );

        try {
            const incoming = [];
            let totalSkipped = 0;
            const names = [];

            for (let i = 0; i < files.length; i++) {
                const file = files[i];
                setImportingUI(
                    true,
                    `${isAppend ? '正在追加解析報表' : '正在解析報表'}（第 ${i + 1} / ${files.length} 檔）`,
                    `目前讀取：${file.name}`
                );
                // 讓出一個事件迴圈以便瀏覽器繪製載入中狀態，避免大檔解析前畫面未更新
                await new Promise((resolve) => setTimeout(resolve, 0));
                const res = await Parser.parseFile(file, window.XLSX);
                incoming.push(...res.records);
                totalSkipped += res.skipped;
                names.push(file.name);
            }

            if (incoming.length === 0) {
                const skipInfo = totalSkipped > 0 ? `（略過 ${totalSkipped} 筆無效列）` : '';
                showToast(`檔案內未解析出有效車號與時間欄位${skipInfo}，請確認報表格式`);
                return;
            }

            let toastMsg = '';
            const rawReadInBatch = incoming.length + totalSkipped;
            const skipMsg = totalSkipped > 0 ? `，無效 ${totalSkipped} 列` : '';
            const merges = [];
            const merged = Analyzer.mergeUniqueRecords(isAppend ? state.allRecords : [], incoming, (kept, duplicate) => {
                // 僅保留比對所需的來源，不將累積中的來源陣列逐次複製到紀錄。
                merges.push({ kept: sourceLabel(kept), duplicate });
            });
            Parser.enrichMissingRemarks(merged.records);
            state.allRecords = merged.records;
            state.importMerges = isAppend ? state.importMerges.concat(merges) : merges;
            if (isAppend) {
                state.importStats.totalRead += rawReadInBatch;
                state.importStats.skipped += totalSkipped;
                state.importStats.importDuplicates += merged.duplicatesSkipped;
                state.fileNames.push(...names);
                const dupMsg = merged.duplicatesSkipped > 0 ? `，略過 ${merged.duplicatesSkipped} 筆完全重複` : '';
                toastMsg = `已追加 ${merged.added.toLocaleString()} 筆新紀錄${dupMsg}${skipMsg}`;
            } else {
                state.fileNames = names;
                state.allRecords = merged.records;
                state.importStats = {
                    totalRead: rawReadInBatch,
                    skipped: totalSkipped,
                    importDuplicates: merged.duplicatesSkipped
                };
                clearScope(state.defaultTime);
                const dupMsg = merged.duplicatesSkipped > 0 ? `，略過 ${merged.duplicatesSkipped} 筆完全重複` : '';
                toastMsg = `已匯入 ${names.length} 份報表，分析用 ${merged.records.length.toLocaleString()} 筆${dupMsg}${skipMsg}`;
            }

            state.colorMap = Analyzer.assignPlateColors(state.allRecords);
            state.recordsLimit = RECORDS_PAGE_SIZE;

            $('btnAudit').classList.remove('hidden');
            $('btnResetScope').disabled = false;
            els.emptyStage.classList.add('hidden');
            els.btnExport.disabled = false;
            els.btnAppendLabel.classList.remove('hidden');

            recomputeAndRender({ autoFitMap: true });
            showToast(toastMsg);
        } catch (err) {
            console.error(err);
            showToast(`讀取檔案失敗：${err.message || err}`);
        } finally {
            setImportingUI(false, '正在解析報表…', '請稍候，解析完成前請勿重複匯入');
            els.fileInput.value = '';
            els.appendFileInput.value = '';
        }
    }

    /* ========================
       核心重新計算（1. 先套時段 -> 2. 再套日期 -> 3. 四分頁彙總）
       ======================== */
    function recomputeAndRender(opts) {
        const options = opts || {};
        updateTimeBadges();

        if (state.allRecords.length === 0) {
            els.dayStrip.classList.add('hidden');
            state.allPlateCounts = new Map();
            renderSelectedPlatesBar();
            hidePlateSuggest();
            renderEmptyLists();
            return;
        }

        // 建立全資料車號計數索引（僅排除 excludedPlates，供搜尋快速多選用）
        const allPlateCounts = new Map();
        for (const r of state.allRecords) {
            if (state.excludedPlates.has(r.plate)) continue;
            allPlateCounts.set(r.plate, (allPlateCounts.get(r.plate) || 0) + 1);
        }
        state.allPlateCounts = allPlateCounts;

        // 僅清理已不存在於報表或已被排除的已選車號；跨搜尋與切換時段／日期保留已選
        for (const p of Array.from(state.selectedPlates)) {
            if (!allPlateCounts.has(p)) state.selectedPlates.delete(p);
        }

        const baseOpts = {
            startTime: state.startTime,
            endTime: state.endTime,
            selectedHours: state.selectedHours,
            selectedDays: state.selectedDays,
            keyword: state.keyword,
            enableDedup: state.enableDedup,
            dedupSeconds: state.dedupSeconds,
            excludedPlates: state.excludedPlates
        };

        // 未選車號（0 台）＝不限車號（顯示全部）；已選 1 台以上＝鎖定僅看已選車號
        // 當搜尋框正在找車號（命中任一車號，如輸入 "316"、"28" 連續多選）時，不拿該車號關鍵字反過來過濾掉其他已選車號；
        // 若輸入的是純處所關鍵字（未命中任何車號，如 "忠孝路"），才套用於已選車組做處所交集查詢。
        const hasPlateScope = state.selectedPlates.size > 0;
        const isPlateSearchKeyword = Boolean(state.keyword.trim()) && getPlateSuggestions(state.keyword).length > 0;
        const scopeOpts = {
            ...baseOpts,
            keyword: hasPlateScope && isPlateSearchKeyword ? '' : baseOpts.keyword,
            includePlates: hasPlateScope ? state.selectedPlates : null
        };

        // Step 1：先套用時段（不限日期）以產生日期場次列（跟著已選車號變動）
        // 重要：不因搜尋無交集而自動移除 state.selectedDays，避免靜默放寬使用者指定日期
        const timeOnlyRes = Analyzer.filterRecords(state.allRecords, {
            ...scopeOpts,
            skipDayFilter: true
        });
        state.timeMatchedCount = timeOnlyRes.records.length;
        state.dayBuckets = Analyzer.summarizeDayBuckets(timeOnlyRes.records, scopeOpts);
        state.lastScopeOpts = scopeOpts;

        // Step 2：套用日期過濾取得選定範圍最終紀錄（供處所／共現／明細／地圖／匯出使用）
        state.burstMerges = [];
        const filteredRes = Analyzer.filterRecords(state.allRecords, {
            ...scopeOpts,
            onDuplicate: (kept, duplicate, byName) => state.burstMerges.push({ kept, duplicate, byName })
        });
        state.filteredRecords = filteredRes.records;
        state.dedupRemoved = filteredRes.removed;
        state.dedupNameOnlyRemoved = filteredRes.nameOnlyRemoved || 0;
        state.recordsLimit = RECORDS_PAGE_SIZE;

        // Step 3：24H 直方圖（跟著已選車號與選定日期變動）
        const fullDayRes = Analyzer.filterRecords(state.allRecords, {
            ...scopeOpts,
            skipTimeFilter: true,
            skipDayFilter: state.selectedDays.size === 0
        });
        state.hourlyStats = Analyzer.computeHourlyDistribution(fullDayRes.records);

        // Step 4：車號候選清單（不受 selectedPlates 限制，確保隨時可多選加選其他車號）
        const vehicleRes = hasPlateScope
            ? Analyzer.filterRecords(state.allRecords, baseOpts)
            : filteredRes;
        state.vehicleRecords = vehicleRes.records;

        // 彙總四個分頁（候選清單供左側多選，匯出與處所／共現／明細皆以同一批 filteredRecords 計算）
        state.vehicleSummaries = Analyzer.summarizeByVehicle(
            state.vehicleRecords,
            state.colorMap,
            state.vehicleSort,
            baseOpts
        );
        state.scopedVehicleSummaries = Analyzer.summarizeByVehicle(
            state.filteredRecords,
            state.colorMap,
            state.vehicleSort,
            scopeOpts
        );
        els.btnExport.disabled = state.filteredRecords.length === 0;
        state.hotspots = Analyzer.summarizeHotspots(
            state.filteredRecords,
            state.colorMap,
            state.hotspotSort,
            scopeOpts
        );
        state.cooccurrences = Analyzer.detectCooccurrences(
            state.filteredRecords,
            {
                maxMinutes: state.coTimeMin,
                maxMeters: state.coDistMeter,
                minVehicles: state.coMinCars
            },
            state.colorMap
        );
        state.cooccurPairs = Analyzer.summarizeCooccurPairs(
            state.cooccurrences,
            state.colorMap,
            scopeOpts
        );

        renderHeaderStats();
        renderSelectedPlatesBar();
        renderExcludedBar();
        renderHourlyChart();
        renderDayStrip();
        renderTabBadges();
        renderVehicleList();
        renderHotspotList();
        renderCooccurPairs();
        renderCooccurList();
        renderRecordsList();
        renderMapAndLegend(Boolean(options.autoFitMap));
    }

    function updateTimeBadges() {
        const hasCustom = state.selectedHours.size > 0;
        const isOvernight = !hasCustom && Analyzer.isOvernightFilter(state);

        els.overnightBadge.classList.toggle('hidden', !isOvernight);
        if (hasCustom) {
            els.customHoursBadge.textContent = `自選 ${state.selectedHours.size} 時段 ✕`;
            els.customHoursBadge.classList.remove('hidden');
        } else {
            els.customHoursBadge.classList.add('hidden');
        }

        $('defaultTimeLabel').textContent = '匯入預設 ' + state.defaultTime.replace(',', '–');
        $('btnSaveTime').disabled = hasCustom;
        $('btnSaveTime').title = hasCustom ? '請先切回連續時段' : '僅記住開始與結束時間';
        const currentKey = hasCustom ? '' : `${state.startTime},${state.endTime}`;
        document.querySelectorAll('.chip[data-preset]').forEach((btn) => {
            btn.classList.toggle('active', btn.dataset.preset === currentKey);
            btn.setAttribute('aria-pressed', String(btn.dataset.preset === currentKey));
        });
        renderFilterSummaryBar();
    }

    function renderFilterSummaryBar() {
        const isOvernight = Analyzer.isOvernightFilter(state);
        const unit = isOvernight ? '晚' : '日';
        const timePart =
            state.selectedHours.size > 0
                ? `自選 ${state.selectedHours.size} 時段`
                : `${state.startTime}–${state.endTime}${isOvernight ? ' 跨夜' : ''}`;

        let dayPart = '全部';
        if (state.selectedDays.size === 1) {
            const onlyKey = Array.from(state.selectedDays)[0];
            const bucket = state.dayBuckets.find((b) => b.key === onlyKey) || formatDayBucketMeta(onlyKey, isOvernight);
            dayPart = isOvernight ? bucket.shortLabel : `${bucket.shortLabel}${unit}`;
        } else if (state.selectedDays.size > 1) {
            dayPart = `已選 ${state.selectedDays.size} ${unit}`;
        } else if (state.dayBuckets.length > 0) {
            dayPart = `全部 ${state.dayBuckets.length} ${unit}`;
        }

        const dedupActive = state.enableDedup && state.dedupRemoved > 0;
        const dedupPart = state.enableDedup && state.dedupSeconds ? '｜去重 ' + state.dedupSeconds + ' 秒' : '｜未去重';
        const summary = `${timePart}｜${dayPart}`;
        if (els.leftFilterSummaryText) {
            els.leftFilterSummaryText.textContent = `${summary}${dedupPart}`;
        }
        if (els.leftFilterSummary) {
            els.leftFilterSummary.title = dedupActive
                ? `${summary}（已啟用同車同點 ${state.dedupSeconds} 秒內去重，合併 ${state.dedupRemoved} 筆）`
                : '點擊展開或收合下方時段與日期列';
        }
        if (els.dockSummaryText) els.dockSummaryText.textContent = `${summary}${dedupPart}`;
    }

    function renderHeaderStats() {
        const total = state.allRecords.length;
        const matched = state.filteredRecords.length;
        const totalCars = state.scopedVehicleSummaries.length;
        const selectedCount = state.selectedPlates.size;
        const firstFile = state.fileNames[0] || '';
        const fileLabel =
            state.fileNames.length > 1
                ? `${firstFile} 等 ${state.fileNames.length} 檔`
                : firstFile;

        const unit = Analyzer.isOvernightFilter(state) ? '晚' : '日';
        const dayNote = state.selectedDays.size > 0 ? `・${state.selectedDays.size}${unit}` : '';
        const carFocusHtml = selectedCount > 0
            ? `已選 <strong>${selectedCount}</strong> 車・<strong>${matched.toLocaleString()}</strong> 筆${dayNote}`
            : `符合 <strong>${matched.toLocaleString()}</strong> 筆・<strong>${totalCars}</strong> 車${dayNote}`;
        const dedupActive = state.enableDedup && state.dedupRemoved > 0;
        const nameOnlyHint = state.dedupNameOnlyRemoved > 0
            ? `；其中 ${state.dedupNameOnlyRemoved} 筆因缺座標改依同名比對`
            : '';
        const dedupBadgeHtml = dedupActive
            ? `<button type="button" class="stat-dedup-btn" id="btnHeaderDedupHint" title="已啟用「同車同點 ${state.dedupSeconds} 秒內（有座標以 40 公尺內）去重」，合併 ${state.dedupRemoved.toLocaleString()} 筆${nameOnlyHint}，點擊展開進階設定調整或關閉">已去重 ${state.dedupRemoved.toLocaleString()} 筆</button>`
            : '';

        const readTotal = state.importStats.totalRead || total;
        const hasImportDiff = state.importStats.importDuplicates > 0 || state.importStats.skipped > 0;
        const importDetailTitle = `總讀入 ${readTotal.toLocaleString()} 列｜無效 ${state.importStats.skipped.toLocaleString()} 列｜匯入完全重複 ${state.importStats.importDuplicates.toLocaleString()} 列｜分析用 ${total.toLocaleString()} 筆`;
        const countLabelHtml = hasImportDiff
            ? `讀入 ${readTotal.toLocaleString()}→分析 <strong>${total.toLocaleString()}</strong> 筆`
            : `分析 <strong>${total.toLocaleString()}</strong> 筆`;

        els.headerStats.innerHTML = `
            <span class="stat-text" title="${escapeHtml(state.fileNames.join('、'))}">${escapeHtml(fileLabel)}</span>
            <span class="stat-sep">｜</span>
            <span class="stat-text" title="${escapeHtml(importDetailTitle)}">${countLabelHtml}</span>
            <span class="stat-sep">｜</span>
            <span class="stat-text stat-focus">${carFocusHtml}</span>
            ${dedupBadgeHtml}
        `;

        els.btnExport.title = matched ? '匯出 ' + totalCars + ' 車、' + matched.toLocaleString() + ' 筆明細與分析條件' : '沒有符合條件的資料';
        els.dedupSavedInfo.textContent = dedupActive
            ? `已合併 ${state.dedupRemoved.toLocaleString()} 筆`
            : '';
        if (els.advActiveDot) {
            els.advActiveDot.classList.toggle('hidden', !dedupActive);
        }
        renderFilterSummaryBar();
    }

    function renderSelectedPlatesBar() {
        if (!els.selectedPlatesBar) return;
        const count = state.selectedPlates.size;
        if (count === 0) {
            els.selectedPlatesBar.classList.add('hidden');
            return;
        }
        els.selectedPlatesBar.classList.remove('hidden');
        els.selectedPlatesLabel.textContent = `已選 ${count} 車 · 結果及匯出限已選車號`;
        els.selectedPlatesChips.innerHTML = Array.from(state.selectedPlates)
            .sort()
            .map((plate) => {
                const color = state.colorMap.get(plate) || '#1E4E79';
                return `
                    <button type="button" class="selected-chip" data-unselect-plate="${escapeHtml(plate)}" title="點擊取消選取 ${escapeHtml(plate)}">
                        <i style="background:${escapeHtml(color)}"></i>
                        <span>${escapeHtml(plate)}</span>
                        <span class="sc-x">✕</span>
                    </button>
                `;
            })
            .join('');
    }

    function getPlateSuggestions(rawQuery) {
        const parsed = Analyzer.parseKeywordQuery(rawQuery);
        if (parsed.groups.length === 0 || state.allPlateCounts.size === 0) return [];

        const terms = parsed.groups
            .flat()
            .map((t) => Analyzer.normalizePlateToken(t))
            .filter((t) => t.length >= 1);
        if (terms.length === 0) return [];

        const matched = [];
        for (const [plate, count] of state.allPlateCounts.entries()) {
            const hit = terms.some((t) => plate.includes(t));
            if (hit) {
                matched.push({
                    plate,
                    count,
                    color: state.colorMap.get(plate) || '#1E4E79',
                    selected: state.selectedPlates.has(plate)
                });
            }
        }
        matched.sort((a, b) => b.count - a.count || a.plate.localeCompare(b.plate));
        return matched;
    }

    function hidePlateSuggest() {
        if (els.plateSuggestPopover) {
            els.plateSuggestPopover.classList.add('hidden');
        }
    }

    function renderPlateSuggestPopover() {
        if (!els.plateSuggestPopover) return;
        const raw = state.keyword.trim();
        if (!raw || state.allRecords.length === 0) {
            hidePlateSuggest();
            return;
        }
        const suggestions = getPlateSuggestions(raw);
        if (suggestions.length === 0) {
            hidePlateSuggest();
            return;
        }

        const shown = suggestions.slice(0, 12);
        const unselectedCount = suggestions.filter((s) => !s.selected).length;
        const addAllBtn = unselectedCount > 0
            ? `<button type="button" class="txt-btn" id="btnSuggestAddAll">全部加入已選 (${suggestions.length})</button>`
            : `<button type="button" class="txt-btn" id="btnSuggestAddAll">套用並清搜尋</button>`;

        els.plateSuggestPopover.innerHTML = `
            <div class="psp-head">
                <span>車號多選：符合 ${suggestions.length} 台</span>
                <div class="psp-actions">
                    ${addAllBtn}
                    <button type="button" class="txt-btn" id="btnSuggestClose">完成</button>
                </div>
            </div>
            <div class="psp-list">
                ${shown.map((s) => `
                    <label class="psp-item ${s.selected ? 'is-selected' : ''}" data-suggest-plate="${escapeHtml(s.plate)}">
                        <input type="checkbox" ${s.selected ? 'checked' : ''} data-suggest-check="${escapeHtml(s.plate)}">
                        <span class="psp-dot" style="background:${escapeHtml(s.color)}"></span>
                        <span class="psp-plate">${escapeHtml(s.plate)}</span>
                        <span class="psp-stat">${s.count} 次</span>
                    </label>
                `).join('')}
            </div>
        `;
        els.plateSuggestPopover.classList.remove('hidden');
    }

    function renderExcludedBar() {
        if (state.excludedPlates.size === 0) {
            els.excludedBar.classList.add('hidden');
            return;
        }
        els.excludedBar.classList.remove('hidden');
        els.excludedChips.innerHTML = Array.from(state.excludedPlates)
            .sort()
            .map((plate) => `<button type="button" class="excluded-chip" data-restore-plate="${escapeHtml(plate)}" title="點擊還原此車號">${escapeHtml(plate)} ✕</button>`)
            .join('');
    }

    function renderHourlyChart() {
        // 已選範圍用最終明細計數，其餘時段保留全天背景，避免把整小時計入部分分鐘。
        const actual = Analyzer.computeHourlyDistribution(state.filteredRecords);
        const startMin = Analyzer.parseHHMM(state.startTime);
        const endMin = Analyzer.parseHHMM(state.endTime);
        const activeSet = getActiveHoursSet();
        const stats = state.hourlyStats.map(s => activeSet.has(s.hour) ? actual[s.hour] : s);
        const maxCount = Math.max(1, ...stats.map((s) => s.count));

        let peakCount = 0;
        for (const s of stats) {
            if (activeSet.has(s.hour) && s.count > peakCount) peakCount = s.count;
        }

        els.hourlyChart.innerHTML = stats.map((s) => {
            const pct = s.count === 0 ? 4 : Math.max(12, Math.round((s.count / maxCount) * 100));
            const inWin = activeSet.has(s.hour);
            const isPeak = inWin && peakCount > 0 && s.count === peakCount;
            const start = s.hour * 60;
            const minutes = [];
            for (let m = 0; m < 60; m++) {
                if (inWin && (state.selectedHours.size || Analyzer.isMinuteInWindow(start + m, startMin, endMin))) {
                    minutes.push(m);
                }
            }
            const partial = minutes.length > 0 && minutes.length < 60;
            const selected = !inWin ? '未選' : partial ? '部分選取' : '已選';
            const cls = ['hour-col', partial ? 'partial-hour' : '', inWin ? 'in-window' : '', isPeak ? 'is-peak' : ''].filter(Boolean).join(' ');
            const hh = pad2(s.hour);
            const range = !partial ? hh + ':00–' + hh + ':59'
                : minutes.length === 1 + minutes[minutes.length - 1] - minutes[0]
                    ? hh + ':' + pad2(minutes[0]) + '–' + hh + ':' + pad2(minutes[minutes.length - 1])
                    : state.startTime + '–' + hh + ':59、' + hh + ':00–' + state.endTime;
            const zeroCls = s.count === 0 ? ' is-zero' : '';
            return `
                <div class="${cls}" data-hour="${s.hour}" data-count="${s.count}" data-cars="${s.vehicleCount}" title="${selected} ${range}｜${s.count} 筆・${s.vehicleCount} 車">
                    <span class="hour-count${zeroCls}">${s.count}</span>
                    <div class="hour-bar-slot">
                        <div class="hour-bar" style="height:${pct}%"></div>
                    </div>
                </div>
            `;
        }).join('');
    }

    function renderDayStrip() {
        const isOvernight = Analyzer.isOvernightFilter(state);
        const bucketMap = new Map(state.dayBuckets.map((b) => [b.key, b]));
        for (const dayKey of state.selectedDays) {
            if (!bucketMap.has(dayKey)) {
                const meta = formatDayBucketMeta(dayKey, isOvernight);
                bucketMap.set(dayKey, {
                    ...meta,
                    count: 0,
                    vehicleCount: 0
                });
            }
        }
        const displayBuckets = Array.from(bucketMap.values()).sort((a, b) => a.key.localeCompare(b.key));

        if (displayBuckets.length === 0) {
            els.dayStrip.classList.add('hidden');
            return;
        }

        els.dayStrip.classList.remove('hidden');
        els.dayStripHint.textContent = isOvernight
            ? '當晚→隔日凌晨・Ctrl多選'
            : '點單日看軌跡・Ctrl多選';

        // 寬版底部時間軸可單行容納約 10 天，超過 10 天才顯示「展開 / 收合」鈕
        const needWrapToggle = displayBuckets.length > 10;
        els.btnToggleDayWrap.classList.toggle('hidden', !needWrapToggle);
        els.btnToggleDayWrap.textContent = state.dayStripExpanded ? '收合' : '展開';
        els.dayChips.classList.toggle('expanded', state.dayStripExpanded);
        const dayWrap = $('dayChipsWrap');
        if (dayWrap) dayWrap.classList.toggle('is-expanded', state.dayStripExpanded);

        const allActive = state.selectedDays.size === 0;
        const allBtn = `
            <button type="button" class="day-chip ${allActive ? 'active' : ''}" data-day-key="ALL" title="顯示目前條件下全部日期紀錄（並清除已選日期）">
                全部 <span class="dc-cnt">${state.timeMatchedCount}</span>
            </button>
        `;

        const dayBtns = displayBuckets.map((b) => {
            const active = state.selectedDays.has(b.key);
            const titleText = b.count === 0
                ? `${b.fullLabel}｜目前條件下 0 筆（點一下或點「全部」可取消日期鎖定）`
                : `${b.fullLabel}｜${b.count} 筆・${b.vehicleCount} 車（點一下單看，Ctrl+點可複選）`;
            return `
                <button type="button" class="day-chip ${active ? 'active' : ''}" data-day-key="${escapeHtml(b.key)}" title="${escapeHtml(titleText)}">
                    ${escapeHtml(b.shortLabel)} <span class="dc-cnt">${b.count}</span>
                </button>
            `;
        }).join('');

        els.dayChips.innerHTML = allBtn + dayBtns;
    }

    function renderTabBadges() {
        els.badgeVehicles.textContent = state.vehicleSummaries.length;
        els.badgeHotspots.textContent = state.hotspots.length;
        els.badgeCooccur.textContent = state.cooccurrences.length;
        els.badgeRecords.textContent = state.filteredRecords.length;
    }

    function renderVehicleList() {
        $('vehicleHint').textContent = state.selectedPlates.size >= 2 ? '點列標示・勾選增減' : '點車號單選・勾選框多選';
        els.btnSelectAllVehicles.textContent = state.keyword.trim() ? '加入已選' : '全選';
        if (state.vehicleSummaries.length === 0) {
            els.vehicleList.innerHTML = `<div class="list-empty">此時間與日期下無符合車輛。<br>可點上方「全部」日期或在柱狀圖拖曳選取其他時段。</div>`;
            return;
        }

        els.vehicleList.innerHTML = state.vehicleSummaries.map((v) => {
            const selected = state.selectedPlates.has(v.plate);
            const topPlace = v.topPlaces[0] ? `${v.topPlaces[0].name} (${v.topPlaces[0].count})` : '無處所資訊';
            const extraCount = v.placeCount > 1 ? ` 等 ${v.placeCount} 處` : '';

            return `
                <article class="ledger-row vehicle-row ${selected ? 'selected' : ''}" data-plate="${escapeHtml(v.plate)}" style="--car-color:${escapeHtml(v.color)}">
                    <div class="vr-main">
                        <input type="checkbox" class="vr-check" ${selected ? 'checked' : ''} aria-label="多選 ${escapeHtml(v.plate)}">
                        <span class="vr-dot"></span>
                        <button type="button" class="vr-plate">${escapeHtml(v.plate)}</button>
                        <button type="button" class="vr-only hidden">只看此車</button>
                        <span class="vr-stat"><strong>${v.count}</strong>次 · <strong>${v.days}</strong>${escapeHtml(v.dayUnit)}</span>
                        <button type="button" class="vr-exclude" data-exclude-plate="${escapeHtml(v.plate)}" title="暫時排除此車號">排除</button>
                    </div>
                    <div class="vr-sub">
                        <span class="vr-place" title="${escapeHtml(topPlace + extraCount)}">${escapeHtml(topPlace + extraCount)}</span>
                        <span class="vr-peak">${pad2(v.peakHour)}時最多</span>
                    </div>
                </article>
            `;
        }).join('');
    }

    function renderHotspotList() {
        if (state.hotspots.length === 0) {
            els.hotspotList.innerHTML = `<div class="list-empty">尚無處所熱點資料。</div>`;
            return;
        }

        els.hotspotList.innerHTML = state.hotspots.map((hs, idx) => {
            const rank = idx + 1;
            const platesHtml = hs.vehicles.slice(0, 6).map((v) => `
                <span class="inline-plate">
                    <i style="background:${escapeHtml(v.color)}"></i>${escapeHtml(v.plate)} (${v.count})
                </span>
            `).join('');
            const more = hs.vehicles.length > 6 ? `<span>+${hs.vehicles.length - 6}車</span>` : '';

            return `
                <article class="ledger-row hotspot-row" data-place-key="${escapeHtml(hs.placeKey)}" data-lat="${hs.lat ?? ''}" data-lng="${hs.lng ?? ''}">
                    <div class="hr-top">
                        <span class="hr-rank ${rank <= 3 ? 'top3' : ''}">${String(rank).padStart(2, '0')}</span>
                        <span class="hr-name">${escapeHtml(hs.name)}</span>
                        <span class="hr-stat"><strong>${hs.vehicleCount}</strong>車 · <strong>${hs.count}</strong>次</span>
                    </div>
                    <div class="hr-plates">${platesHtml}${more}</div>
                </article>
            `;
        }).join('');
    }

    /* ---------- 共現分頁頂部：共現車組排行 ---------- */
    function renderCooccurPairs() {
        if (state.cooccurPairs.length === 0) {
            els.cooccurPairsBox.classList.add('hidden');
            return;
        }
        // 優先顯示共現 >= 2 次的共現車組；若全部皆為 1 次則列出前 3 組供快速比對
        const repeated = state.cooccurPairs.filter((p) => p.eventCount >= 2);
        const list = repeated.length > 0 ? repeated.slice(0, 6) : state.cooccurPairs.slice(0, 3);
        const heading =
            repeated.length > 0
                ? `重複共現車組排行（共 ${repeated.length} 組 ≥2次）`
                : '共現車組（點擊同圖比對）';

        els.cooccurPairsBox.classList.remove('hidden');
        els.cooccurPairsBox.innerHTML = `
            <div class="pairs-title">
                <span>${escapeHtml(heading)}</span>
                <span style="font-weight:500;color:var(--ink-muted);">點擊高亮所有共現點</span>
            </div>
            ${list.map((p) => `
                <div class="pair-item" data-pair-key="${escapeHtml(p.key)}" title="點擊在地圖同時顯示這 2 台車並標出所有共現處所">
                    <span class="pair-plates">
                        <span class="inline-plate"><i style="background:${escapeHtml(p.colors[0])}"></i>${escapeHtml(p.plates[0])}</span>
                        <span style="color:var(--ink-muted);">+</span>
                        <span class="inline-plate"><i style="background:${escapeHtml(p.colors[1])}"></i>${escapeHtml(p.plates[1])}</span>
                    </span>
                    <span class="pair-meta"><strong>${p.eventCount}</strong>次 · ${p.placeCount}處 · ${p.dayCount}${escapeHtml(p.dayUnit)}</span>
                </div>
            `).join('')}
        `;
    }

    function renderCooccurList() {
        if (state.cooccurrences.length === 0) {
            if (state.selectedPlates.size === 1) {
                const onlyPlate = Array.from(state.selectedPlates)[0];
                els.cooccurList.innerHTML = `<div class="list-empty">目前已單選 <strong>${escapeHtml(onlyPlate)}</strong>（共現需至少 ${state.coMinCars} 台車）。<br>請多勾選其他車號進行共現比對，或點上方「清除已選」檢視全體共現。</div>`;
                return;
            }
            if (state.selectedPlates.size >= 2) {
                els.cooccurList.innerHTML = `<div class="list-empty">已選定的 ${state.selectedPlates.size} 台車在 ±${state.coTimeMin} 分鐘、≤${state.coDistMeter} 公尺條件下無彼此共現。<br>可放寬上方數值或調整時段／日期。</div>`;
                return;
            }
            els.cooccurList.innerHTML = `<div class="list-empty">在 ±${state.coTimeMin} 分鐘、≤${state.coDistMeter} 公尺條件下，無 ${state.coMinCars} 車以上符合共現條件。<br>可放寬上方數值或點「全部」日期再觀察。</div>`;
            return;
        }

        els.cooccurList.innerHTML = state.cooccurrences.slice(0, 150).map((ev) => {
            const membersHtml = ev.members.map((m) => `
                <span class="inline-plate" title="${escapeHtml(m.firstTime)}">
                    <i style="background:${escapeHtml(m.color)}"></i>${escapeHtml(m.plate)} (${escapeHtml(m.shortTime.slice(0, 5))})
                </span>
            `).join('');

            return `
                <article class="ledger-row cooccur-row" data-co-id="${escapeHtml(ev.id)}">
                    <div class="co-top">
                        <span class="co-time">${escapeHtml(ev.startRocTime)}</span>
                        <span class="co-span">${ev.vehicleCount} 車・${escapeHtml(ev.spanLabel)}</span>
                    </div>
                    <div class="co-place">${escapeHtml(ev.placeName)}</div>
                    <div class="co-bottom">
                        <div class="co-plates">${membersHtml}</div>
                        <span class="co-go">地圖查看 →</span>
                    </div>
                </article>
            `;
        }).join('');
    }

    function renderRecordsList() {
        const list = state.filteredRecords;
        if (els.recordsScopeHint) {
            els.recordsScopeHint.textContent =
                state.selectedPlates.size > 0
                    ? `僅顯示已選 ${state.selectedPlates.size} 台車`
                    : '全部車輛（未指定車號）';
        }

        const shownCount = Math.min(list.length, state.recordsLimit);
        els.recordsCountNote.textContent =
            shownCount < list.length
                ? `顯示 ${shownCount} / 共 ${list.length.toLocaleString()} 筆`
                : `共 ${list.length.toLocaleString()} 筆`;

        if (list.length === 0) {
            els.recordsList.innerHTML = `<div class="list-empty">無符合明細紀錄。</div>`;
            return;
        }

        const rowsHtml = list.slice(0, shownCount).map((r) => {
            const color = state.colorMap.get(r.plate) || '#1E4E79';
            const rawNote = r.rawPlate && r.rawPlate !== r.plate ? ` title="原始車號：${escapeHtml(r.rawPlate)}"` : '';
            return `
                <article class="ledger-row record-row" data-rec-plate="${escapeHtml(r.plate)}" data-place-key="${escapeHtml(r.placeKey)}" data-lat="${r.lat ?? ''}" data-lng="${r.lng ?? ''}">
                    <div class="rec-top">
                        <span class="inline-plate" style="font-weight:700;color:var(--ink-primary);"${rawNote}>
                            <i style="background:${escapeHtml(color)}"></i>${escapeHtml(r.plate)}
                        </span>
                        <span class="rec-time">${escapeHtml(r.rocDateTime)}</span>
                    </div>
                    <div class="rec-place" title="${escapeHtml(r.placeName)}">${escapeHtml(r.placeName)}</div>
                </article>
            `;
        }).join('');

        const remain = list.length - shownCount;
        const moreBtn =
            remain > 0
                ? `<div class="load-more-wrap"><button type="button" class="btn-subtle" id="btnLoadMoreRecords">載入更多（尚有 ${remain.toLocaleString()} 筆）</button></div>`
                : '';

        els.recordsList.innerHTML = rowsHtml + moreBtn;
    }

    function renderEmptyLists() {
        els.cooccurPairsBox.classList.add('hidden');
        els.vehicleList.innerHTML = `<div class="list-empty">請先匯入車牌辨識報表（.xlsx / .csv）。</div>`;
        els.hotspotList.innerHTML = `<div class="list-empty">請先匯入報表以分析聚集處所。</div>`;
        els.cooccurList.innerHTML = `<div class="list-empty">請先匯入報表以偵測時空共現紀錄。</div>`;
        els.recordsList.innerHTML = `<div class="list-empty">尚無紀錄。</div>`;
    }

    function renderMapAndLegend(autoFit) {
        renderMapMode();
        renderOverview();
        const selectedRecords = state.selectedPlates.size > 0 ? state.filteredRecords : [];
        const cooccurPlaceKeys = new Set(state.cooccurrences.map((e) => e.placeKey));

        const res = mapCtrl.renderData({
            records: selectedRecords,
            colorMap: state.colorMap,
            showTrack: state.showTrack,
            showHotspotSize: state.showHotspotSize,
            cooccurPlaceKeys,
            autoFit
        });

        const selectedCount = state.selectedPlates.size;
        if (state.allRecords.length === 0) {
            els.mapSummaryText.textContent = '請匯入報表並點選車號以檢視點位';
            els.mapLegend.classList.add('hidden');
            return;
        }

        if (selectedCount === 0) {
            els.mapSummaryText.textContent = '未選取車號：點擊左側車號即可顯示點位';
            els.mapLegend.classList.add('hidden');
            return;
        }

        const isOvernight = Analyzer.isOvernightFilter(state);
        const unit = isOvernight ? '晚' : '日';
        let dayLabel = '';
        if (state.selectedDays.size === 1) {
            const onlyKey = Array.from(state.selectedDays)[0];
            const bucket = state.dayBuckets.find((b) => b.key === onlyKey) || formatDayBucketMeta(onlyKey, isOvernight);
            dayLabel = `${bucket.shortLabel}｜`;
        } else if (state.selectedDays.size > 1) {
            dayLabel = `${state.selectedDays.size}${unit}｜`;
        }

        const tripHint = selectedCount === 1 && state.showTrack && res.tripCount > 1 ? `・${res.tripCount} 趟` : '';
        const modeText =
            selectedCount === 1
                ? `聚焦 ${Array.from(state.selectedPlates)[0]}`
                : `多車比對 ${selectedCount} 台車`;
        const missing = selectedRecords.length - res.recordCount;
        const warning = missing ? '・另有 ' + missing + ' 筆無座標' : '';
        els.mapSummaryText.textContent = `${dayLabel}${modeText}｜${res.pointCount} 處點位・${res.recordCount} 筆${tripHint}${warning}`;

        const countByPlate = new Map();
        for (const r of selectedRecords) {
            countByPlate.set(r.plate, (countByPlate.get(r.plate) || 0) + 1);
        }
        const legendItems = Array.from(state.selectedPlates)
            .map((p) => ({ plate: p, count: countByPlate.get(p) || 0, color: state.colorMap.get(p) || '#1E4E79' }))
            .sort((a, b) => b.count - a.count);

        els.mapLegend.classList.remove('hidden');
        els.mapLegend.innerHTML = `
            <div class="legend-title">地圖顯示車號（${legendItems.length}）</div>
            ${legendItems.map((it) => `
                <div class="legend-item" data-plate="${escapeHtml(it.plate)}">
                    <span class="legend-left">
                        <span class="legend-dot" style="background:${escapeHtml(it.color)}"></span>
                        ${escapeHtml(it.plate)}
                    </span>
                    <span class="legend-cnt">${it.count}次</span>
                </div>
            `).join('')}
        `;
    }

    /* ========================
       24H 柱狀圖互動（右拖同日、左拉跨夜、多選開關 / Ctrl 多選）
       ======================== */
    let dragStartHour = null;
    let dragCurrentHour = null;

    function getHourFromPointerEvent(e) {
        const el = document.elementFromPoint(e.clientX, e.clientY);
        const col = el ? el.closest('.hour-col') : null;
        return col ? parseInt(col.dataset.hour, 10) : null;
    }

    function isHourInDragRange(h, startH, endH) {
        if (startH <= endH) return h >= startH && h <= endH;
        return h >= startH || h <= endH;
    }

    function updateDragPreview(startH, endH) {
        els.hourlyChart.querySelectorAll('.hour-col').forEach((col) => {
            const h = parseInt(col.dataset.hour, 10);
            col.classList.toggle('dragging-preview', isHourInDragRange(h, startH, endH));
        });
        const prefix = startH > endH ? '跨午夜：' : '框選：';
        els.chartHoverInfo.textContent = `${prefix}${pad2(startH)}:00 – ${pad2(endH)}:59`;
    }

    function toggleSingleHour(h) {
        if (state.selectedHours.size === 0) {
            state.selectedHours = getActiveHoursSet();
        }
        if (state.selectedHours.has(h)) {
            if (state.selectedHours.size > 1) {
                state.selectedHours.delete(h);
            } else {
                showToast('至少需保留 1 個小時');
                return;
            }
        } else {
            state.selectedHours.add(h);
        }
        const sorted = Array.from(state.selectedHours).sort((a, b) => a - b);
        recomputeAndRender({ autoFitMap: true });
        showToast(`已自選 ${sorted.length} 個小時：${sorted.map((x) => `${pad2(x)}時`).join('、')}`);
    }

    els.hourlyChart.addEventListener('pointerdown', (e) => {
        if (state.allRecords.length === 0) return;
        const col = e.target.closest('.hour-col');
        if (!col) return;
        e.preventDefault();
        const h = parseInt(col.dataset.hour, 10);

        if (state.hourMultiMode || e.ctrlKey || e.metaKey) {
            toggleSingleHour(h);
            return;
        }

        if (e.shiftKey) {
            state.selectedHours.clear();
            state.endTime = `${pad2(h)}:59`;
            syncTimeSelectsFromState();
            recomputeAndRender({ autoFitMap: true });
            showToast(`已設定時段 ${state.startTime} – ${state.endTime}`);
            return;
        }

        dragStartHour = h;
        dragCurrentHour = h;
        els.hourlyChart.setPointerCapture(e.pointerId);
        updateDragPreview(h, h);
    });

    els.hourlyChart.addEventListener('pointermove', (e) => {
        if (dragStartHour !== null) {
            const h = getHourFromPointerEvent(e);
            if (h !== null && h !== dragCurrentHour) {
                dragCurrentHour = h;
                updateDragPreview(dragStartHour, dragCurrentHour);
            }
            return;
        }
        const col = e.target.closest('.hour-col');
        if (!col) return;
        els.chartHoverInfo.textContent = col.title;
    });

    function finishChartDrag(e) {
        if (dragStartHour === null) return;
        const startH = dragStartHour;
        const endH = dragCurrentHour;
        dragStartHour = null;
        dragCurrentHour = null;

        try {
            if (e && e.pointerId !== undefined) els.hourlyChart.releasePointerCapture(e.pointerId);
        } catch (_err) {}

        els.hourlyChart.querySelectorAll('.hour-col.dragging-preview').forEach((c) => c.classList.remove('dragging-preview'));
        state.selectedHours.clear();
        state.startTime = `${pad2(startH)}:00`;
        state.endTime = `${pad2(endH)}:59`;
        syncTimeSelectsFromState();
        recomputeAndRender({ autoFitMap: true });
        const tag = startH > endH ? '跨午夜 ' : '';
        showToast(`已篩選 ${tag}${state.startTime} – ${state.endTime}`);
    }

    els.hourlyChart.addEventListener('pointerup', finishChartDrag);
    els.hourlyChart.addEventListener('pointercancel', finishChartDrag);
    els.hourlyChart.addEventListener('mouseleave', () => {
        if (dragStartHour === null) {
            els.chartHoverInfo.textContent = state.hourMultiMode ? '點擊各柱狀自由開關小時' : '右拖同日・左拉跨夜';
        }
    });

    // 多選小時開關 & 點擊自選標籤重置
    els.btnHourMultiToggle.addEventListener('click', () => {
        state.hourMultiMode = !state.hourMultiMode;
        els.btnHourMultiToggle.setAttribute('aria-pressed', String(state.hourMultiMode));
        els.chartHoverInfo.textContent = state.hourMultiMode ? '點擊各柱狀自由開關小時' : '右拖同日・左拉跨夜';
        if (state.hourMultiMode) showToast('已開啟柱狀圖多選模式：直接點柱子即可開關');
    });

    els.customHoursBadge.addEventListener('click', () => {
        state.selectedHours.clear();
        state.hourMultiMode = false;
        els.btnHourMultiToggle.setAttribute('aria-pressed', 'false');
        els.chartHoverInfo.textContent = '右拖同日・左拉跨夜';
        recomputeAndRender({ autoFitMap: true });
        showToast(`已清除自選時段，切回 ${state.startTime} – ${state.endTime}`);
    });

    /* ========================
       日期場次膠囊列互動（含滾輪橫向滑動與展開收合）
       ======================== */
    els.dayChips.addEventListener('wheel', (e) => {
        if (!state.dayStripExpanded && Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
            if (els.dayChips.scrollWidth > els.dayChips.clientWidth) {
                e.preventDefault();
                els.dayChips.scrollLeft += e.deltaY;
            }
        }
    }, { passive: false });

    els.btnToggleDayWrap.addEventListener('click', () => {
        state.dayStripExpanded = !state.dayStripExpanded;
        els.dayChips.classList.toggle('expanded', state.dayStripExpanded);
        const dayWrap = $('dayChipsWrap');
        if (dayWrap) dayWrap.classList.toggle('is-expanded', state.dayStripExpanded);
        els.btnToggleDayWrap.textContent = state.dayStripExpanded ? '收合' : '展開';
    });

    els.dayChips.addEventListener('click', (e) => {
        const btn = e.target.closest('.day-chip[data-day-key]');
        if (!btn) return;
        const key = btn.dataset.dayKey;

        if (key === 'ALL') {
            state.selectedDays.clear();
        } else if (e.ctrlKey || e.metaKey) {
            if (state.selectedDays.has(key)) {
                state.selectedDays.delete(key);
            } else {
                state.selectedDays.add(key);
            }
        } else {
            if (state.selectedDays.size === 1 && state.selectedDays.has(key)) {
                state.selectedDays.clear();
            } else {
                state.selectedDays.clear();
                state.selectedDays.add(key);
            }
        }

        recomputeAndRender({ autoFitMap: true });
    });

    /* ========================
       匯出 6 工作表 Excel 報表
       ======================== */
    function exportToExcel() {
        flushPendingKeywordFilter();
        if (!window.XLSX || state.filteredRecords.length === 0) {
            showToast('目前無符合條件的資料可匯出');
            return;
        }
        const XLSX = window.XLSX;
        const wb = XLSX.utils.book_new();
        const now = new Date();
        Report.appendAuditSheet(XLSX, wb, state, now);
        const scopeOpts = state.lastScopeOpts || state;
        const unit = Analyzer.isOvernightFilter(scopeOpts) ? '晚' : '天';

        // 五張工作表統一由最終 filteredRecords 衍生，確保車號／處所／共現／明細筆數與車號集合完全一致
        const exportVehicles = state.scopedVehicleSummaries;
        const wsVehicles = XLSX.utils.json_to_sheet(
            exportVehicles.map((v, i) => ({
                '排序': i + 1,
                '車號': v.plate,
                '出現次數': v.count,
                [`出現${unit}數`]: v.days,
                '經過處所數': v.placeCount,
                '最常出現時段': v.peakHourLabel,
                '常經處所 Top3': v.topPlaces.map((p) => `${p.name}(${p.count})`).join('；'),
                '首次出現(民國)': v.firstTime,
                '末次出現(民國)': v.lastTime
            }))
        );
        wsVehicles['!cols'] = [{ wch: 6 }, { wch: 12 }, { wch: 10 }, { wch: 10 }, { wch: 12 }, { wch: 14 }, { wch: 52 }, { wch: 20 }, { wch: 20 }];
        XLSX.utils.book_append_sheet(wb, wsVehicles, '車號彙總');

        const wsHotspots = XLSX.utils.json_to_sheet(
            state.hotspots.map((h, i) => ({
                '排名': i + 1,
                '監視器處所': h.name,
                '不同車數': h.vehicleCount,
                '總出現次數': h.count,
                [`出現${unit}數`]: h.days,
                '經過車號清單': h.vehicles.map((v) => `${v.plate}(${v.count})`).join('、'),
                '經緯度': h.lat !== null ? `(${h.lat.toFixed(6)},${h.lng.toFixed(6)})` : ''
            }))
        );
        wsHotspots['!cols'] = [{ wch: 6 }, { wch: 42 }, { wch: 10 }, { wch: 12 }, { wch: 10 }, { wch: 40 }, { wch: 24 }];
        XLSX.utils.book_append_sheet(wb, wsHotspots, '聚集處所');

        const pairRows = state.cooccurPairs.map((p, i) => ({
            '排名': i + 1,
            '共現車組': `${p.plates[0]} + ${p.plates[1]}`,
            '共現次數': p.eventCount,
            '跨處所數': p.placeCount,
            [`跨${p.dayUnit}數`]: p.dayCount,
            '共同出現處所': p.places.join('；')
        }));
        const wsPairs = XLSX.utils.json_to_sheet(
            pairRows.length > 0 ? pairRows : [{ '說明': '無符合條件的車組' }]
        );
        wsPairs['!cols'] = [{ wch: 6 }, { wch: 22 }, { wch: 10 }, { wch: 10 }, { wch: 10 }, { wch: 54 }];
        XLSX.utils.book_append_sheet(wb, wsPairs, '共現車組排行');

        const coRows = state.cooccurrences.map((e) => ({
            '事件編號': e.id,
            '共現處所': e.placeName,
            '開始時間(民國)': e.startRocTime,
            '結束時間': e.endTimeStr,
            '時間跨度': e.spanLabel,
            '涉及車數': e.vehicleCount,
            '涉及車號': e.plates.join('、'),
            '各車經過時間': e.members.map((m) => `${m.plate}@${m.shortTime}`).join('；'),
            '經緯度': e.lat !== null ? `(${e.lat.toFixed(6)},${e.lng.toFixed(6)})` : ''
        }));
        const wsCo = XLSX.utils.json_to_sheet(
            coRows.length > 0 ? coRows : [{ '說明': `在 ±${state.coTimeMin} 分鐘、${state.coDistMeter} 公尺條件下無共現事件` }]
        );
        wsCo['!cols'] = [{ wch: 10 }, { wch: 38 }, { wch: 20 }, { wch: 12 }, { wch: 12 }, { wch: 10 }, { wch: 26 }, { wch: 42 }, { wch: 24 }];
        XLSX.utils.book_append_sheet(wb, wsCo, '時空共現紀錄');

        const wsDetails = XLSX.utils.json_to_sheet(
            state.filteredRecords.map((r, i) => ({
                '序號': i + 1,
                '車號': r.plate,
                '原始車號': r.rawPlate || r.plate,
                '時間': r.rocDateTime,
                '來源': r.source,
                '處所備註': r.placeName,
                '原始備註': r.rawRemark,
                '經緯度': r.lat !== null ? `(${r.lat},${r.lng})` : '',
                '來源檔案': r.fileName || '',
                '來源列號': r.sheetName ? `${r.sheetName}#${r.sourceRow || ''}` : String(r.sourceRow || '')
            }))
        );
        wsDetails['!cols'] = [{ wch: 7 }, { wch: 12 }, { wch: 12 }, { wch: 20 }, { wch: 10 }, { wch: 42 }, { wch: 38 }, { wch: 24 }, { wch: 22 }, { wch: 14 }];
        XLSX.utils.book_append_sheet(wb, wsDetails, '篩選明細');

        const timeTag =
            state.selectedHours.size > 0
                ? `自選${state.selectedHours.size}時`
                : `${state.startTime.replace(':', '')}-${state.endTime.replace(':', '')}`;
        const dayTag = state.selectedDays.size === 1 ? `_${Array.from(state.selectedDays)[0]}` : '';
        const stamp = `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}`;
        try {
            Report.download(XLSX, wb, `車行軌跡分析_${timeTag}${dayTag}_${stamp}.xlsx`);
            showToast('已產生 6 張工作表，含分析條件與資料核對');
        } catch (_err) {
            showToast('Excel 產生失敗，已保留分析條件與資料，請縮小範圍後重試');
        }
    }

    /* ========================
       事件綁定
       ======================== */
    els.fileInput.addEventListener('change', (e) => handleFiles(e.target.files, 'replace'));
    els.appendFileInput.addEventListener('change', (e) => handleFiles(e.target.files, 'append'));
    els.btnExport.addEventListener('click', exportToExcel);

    // 全域拖放
    let dragCounter = 0;
    window.addEventListener('dragenter', (e) => {
        if (!e.dataTransfer || !Array.from(e.dataTransfer.types).includes('Files')) return;
        e.preventDefault();
        dragCounter++;
        els.dropOverlay.classList.add('active');
    });
    window.addEventListener('dragover', (e) => {
        if (!e.dataTransfer || !Array.from(e.dataTransfer.types).includes('Files')) return;
        e.preventDefault();
    });
    window.addEventListener('dragleave', () => {
        dragCounter = Math.max(0, dragCounter - 1);
        if (dragCounter === 0) els.dropOverlay.classList.remove('active');
    });
    window.addEventListener('drop', (e) => {
        e.preventDefault();
        dragCounter = 0;
        els.dropOverlay.classList.remove('active');
        if (e.dataTransfer && e.dataTransfer.files.length > 0) {
            if (state.isImporting) {
                showToast('報表正在解析匯入中，請稍候完成後再操作');
                return;
            }
            const droppedFiles = Array.from(e.dataTransfer.files);
            const validFiles = droppedFiles.filter((f) => /\.(xlsx|xls|csv)$/i.test(f.name));
            if (validFiles.length > 0 && state.allRecords.length > 0) {
                const confirmed = window.confirm(
                    `目前已載入 ${state.fileNames.length} 份報表（共 ${state.allRecords.length.toLocaleString()} 筆紀錄）。\n\n` +
                    `確定要以拖放的 ${validFiles.length} 份檔案「覆蓋」現有分析結果嗎？\n\n` +
                    `按「取消」將保留現有資料（如需合併請改點右上角「＋追加」）。`
                );
                if (!confirmed) {
                    showToast('已取消拖放覆蓋，保留現有分析結果');
                    return;
                }
            }
            handleFiles(droppedFiles, 'replace');
        }
    });

    // 24H 時間下拉選單與快速按鈕
    [els.startHour, els.startMin, els.endHour, els.endMin].forEach((sel) => {
        sel.addEventListener('change', () => {
            readTimeFromSelects();
            recomputeAndRender({ autoFitMap: true });
        });
    });

    document.querySelectorAll('.chip[data-preset]').forEach((chip) => {
        chip.addEventListener('click', () => {
            setTimeRange(chip.dataset.preset);
            recomputeAndRender({ autoFitMap: true });
        });
    });

    els.btnToggleAdvanced.addEventListener('click', () => {
        const opening = els.advancedDrawer.classList.contains('hidden');
        els.advancedDrawer.classList.toggle('hidden', !opening);
        els.btnToggleAdvanced.setAttribute('aria-expanded', String(opening));
    });

    // 點擊頂部「已去重 N 筆」提示直接展開進階抽屜，方便一鍵切換
    els.headerStats.addEventListener('click', (e) => {
        if (!e.target.closest('#btnHeaderDedupHint')) return;
        if (els.workspace.classList.contains('pane-collapsed')) {
            els.workspace.classList.remove('pane-collapsed');
            mapCtrl.invalidateSize();
        }
        els.advancedDrawer.classList.remove('hidden');
        els.btnToggleAdvanced.setAttribute('aria-expanded', 'true');
        els.chkDedup.focus();
    });

    // 關鍵字、車號搜尋快速多選與去重
    els.keywordInput.addEventListener('input', () => {
        state.keyword = els.keywordInput.value;
        els.btnClearKeyword.classList.toggle('hidden', !state.keyword);
        renderPlateSuggestPopover();
        clearTimeout(kwTimer);
        kwTimer = setTimeout(() => {
            kwTimer = null;
            recomputeAndRender({ autoFitMap: false });
        }, 160);
    });
    els.keywordInput.addEventListener('focus', () => {
        if (state.keyword.trim()) renderPlateSuggestPopover();
    });
    els.keywordInput.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            hidePlateSuggest();
            return;
        }
        if (e.key === 'Enter' && els.plateSuggestPopover && !els.plateSuggestPopover.classList.contains('hidden')) {
            const suggestions = getPlateSuggestions(state.keyword);
            if (suggestions.length > 0) {
                e.preventDefault();
                if (suggestions.length === 1) {
                    const p = suggestions[0].plate;
                    if (state.selectedPlates.has(p)) {
                        state.selectedPlates.delete(p);
                    } else {
                        state.selectedPlates.add(p);
                    }
                    state.keyword = '';
                    els.keywordInput.value = '';
                    els.btnClearKeyword.classList.add('hidden');
                    hidePlateSuggest();
                    recomputeAndRender({ autoFitMap: true });
                } else {
                    for (const s of suggestions) state.selectedPlates.add(s.plate);
                    state.keyword = '';
                    els.keywordInput.value = '';
                    els.btnClearKeyword.classList.add('hidden');
                    hidePlateSuggest();
                    recomputeAndRender({ autoFitMap: true });
                    showToast(`已將符合的 ${suggestions.length} 台車加入多選（目前共 ${state.selectedPlates.size} 台）`);
                }
            }
        }
    });
    els.btnClearKeyword.addEventListener('click', () => {
        if (kwTimer !== null) {
            clearTimeout(kwTimer);
            kwTimer = null;
        }
        state.keyword = '';
        els.keywordInput.value = '';
        els.btnClearKeyword.classList.add('hidden');
        hidePlateSuggest();
        recomputeAndRender({ autoFitMap: false });
    });

    if (els.plateSuggestPopover) {
        els.plateSuggestPopover.addEventListener('click', (e) => {
            if (e.target.closest('#btnSuggestClose')) {
                hidePlateSuggest();
                if (state.selectedPlates.size > 0 && state.keyword.trim()) {
                    state.keyword = '';
                    els.keywordInput.value = '';
                    els.btnClearKeyword.classList.add('hidden');
                    recomputeAndRender({ autoFitMap: true });
                }
                return;
            }
            if (e.target.closest('#btnSuggestAddAll')) {
                const suggestions = getPlateSuggestions(state.keyword);
                for (const s of suggestions) state.selectedPlates.add(s.plate);
                state.keyword = '';
                els.keywordInput.value = '';
                els.btnClearKeyword.classList.add('hidden');
                hidePlateSuggest();
                recomputeAndRender({ autoFitMap: true });
                showToast(`已加入 ${suggestions.length} 台車號（目前共 ${state.selectedPlates.size} 台）`);
                return;
            }
        });
        els.plateSuggestPopover.addEventListener('change', (e) => {
            const chk = e.target.closest('input[data-suggest-check]');
            if (!chk) return;
            const plate = chk.dataset.suggestCheck;
            if (chk.checked) {
                state.selectedPlates.add(plate);
            } else {
                state.selectedPlates.delete(plate);
            }
            recomputeAndRender({ autoFitMap: chk.checked });
            renderPlateSuggestPopover();
        });
    }

    document.addEventListener('click', (e) => {
        if (els.searchInputWrap && !els.searchInputWrap.contains(e.target)) {
            hidePlateSuggest();
        }
    });

    if (els.selectedPlatesChips) {
        els.selectedPlatesChips.addEventListener('click', (e) => {
            const btn = e.target.closest('[data-unselect-plate]');
            if (!btn) return;
            state.selectedPlates.delete(btn.dataset.unselectPlate);
            recomputeAndRender({ autoFitMap: false });
            if (state.keyword.trim() && els.plateSuggestPopover && !els.plateSuggestPopover.classList.contains('hidden')) {
                renderPlateSuggestPopover();
            }
        });
    }
    if (els.btnClearSelectedBar) {
        els.btnClearSelectedBar.addEventListener('click', () => {
            state.selectedPlates.clear();
            recomputeAndRender({ autoFitMap: false });
            showToast('已清除選取，其他篩選條件保留');
        });
    }
    els.chkDedup.addEventListener('change', () => {
        state.enableDedup = els.chkDedup.checked;
        savePreferences();
        recomputeAndRender({ autoFitMap: false });
    });
    els.dedupSeconds.addEventListener('change', () => {
        state.dedupSeconds = Math.max(0, parseInt(els.dedupSeconds.value, 10) || 0);
        savePreferences();
        recomputeAndRender({ autoFitMap: false });
    });

    els.excludedChips.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-restore-plate]');
        if (!btn) return;
        state.excludedPlates.delete(btn.dataset.restorePlate);
        recomputeAndRender({ autoFitMap: false });
    });
    els.btnRestoreAllExcluded.addEventListener('click', () => {
        state.excludedPlates.clear();
        recomputeAndRender({ autoFitMap: false });
    });

    // 書籤分頁切換
    document.querySelectorAll('.bm-tab[data-tab]').forEach((tab) => {
        tab.addEventListener('click', () => {
            const name = tab.dataset.tab;
            state.activeTab = name;
            document.querySelectorAll('.bm-tab[data-tab]').forEach((t) => {
                const active = t.dataset.tab === name;
                t.classList.toggle('active', active);
                t.setAttribute('aria-selected', String(active));
            });
            document.querySelectorAll('.tab-pane').forEach((p) => {
                p.classList.toggle('active', p.id === `tab-${name}`);
            });
        });
    });

    // 車號排序、全選／加入已選、清空
    els.vehicleSort.addEventListener('change', () => {
        state.vehicleSort = els.vehicleSort.value;
        savePreferences();
        state.vehicleSummaries = Analyzer.summarizeByVehicle(state.vehicleRecords, state.colorMap, state.vehicleSort, state);
        state.scopedVehicleSummaries = Analyzer.summarizeByVehicle(
            state.filteredRecords,
            state.colorMap,
            state.vehicleSort,
            state.lastScopeOpts || state
        );
        renderVehicleList();
    });
    els.btnSelectAllVehicles.addEventListener('click', () => {
        if (state.vehicleSummaries.length === 0) return;
        const isSearching = Boolean(state.keyword.trim());
        if (isSearching) {
            for (const v of state.vehicleSummaries) state.selectedPlates.add(v.plate);
            const addedCount = state.vehicleSummaries.length;
            state.keyword = '';
            els.keywordInput.value = '';
            els.btnClearKeyword.classList.add('hidden');
            hidePlateSuggest();
            recomputeAndRender({ autoFitMap: true });
            showToast(`已加入 ${addedCount} 台符合車號（目前共 ${state.selectedPlates.size} 台）`);
        } else {
            state.selectedPlates = new Set(state.vehicleSummaries.map((v) => v.plate));
            recomputeAndRender({ autoFitMap: true });
        }
    });
    els.btnClearVehicleSelection.addEventListener('click', () => {
        state.selectedPlates.clear();
        recomputeAndRender({ autoFitMap: false });
    });

    // 車號清單互動
    els.vehicleList.addEventListener('click', (e) => {
        const excludeBtn = e.target.closest('[data-exclude-plate]');
        if (excludeBtn) {
            e.stopPropagation();
            const plate = excludeBtn.dataset.excludePlate;
            state.excludedPlates.add(plate);
            state.selectedPlates.delete(plate);
            recomputeAndRender({ autoFitMap: false });
            showToast(`已排除 ${plate}（可從上方隨時還原）`);
            return;
        }

        const row = e.target.closest('.vehicle-row[data-plate]');
        if (!row) return;
        const plate = row.dataset.plate;

        if (e.target.classList.contains('vr-check')) {
            if (e.target.checked) {
                state.selectedPlates.add(plate);
            } else {
                state.selectedPlates.delete(plate);
            }
            recomputeAndRender({ autoFitMap: e.target.checked });
            return;
        }

        if (state.selectedPlates.size >= 2 && !e.target.closest('.vr-only')) {
            if (!state.selectedPlates.has(plate)) showToast('此車尚未加入比對，勾選方框可加入');
            for (const item of els.vehicleList.querySelectorAll('.vehicle-row')) {
                item.classList.toggle('is-highlighted', item === row);
                item.querySelector('.vr-only').classList.toggle('hidden', item !== row);
            }
            for (const item of els.mapLegend.querySelectorAll('.legend-item')) {
                item.classList.toggle('is-highlighted', item.dataset.plate === plate);
            }
            mapCtrl.highlightPlate(state.selectedPlates.has(plate) ? plate : '');
            return;
        }
        state.selectedPlates.clear();
        state.selectedPlates.add(plate);
        recomputeAndRender({ autoFitMap: true });
    });

    // 聚集處所排序與點擊聚焦
    els.hotspotSort.addEventListener('change', () => {
        state.hotspotSort = els.hotspotSort.value;
        savePreferences();
        state.hotspots = Analyzer.summarizeHotspots(state.filteredRecords, state.colorMap, state.hotspotSort, state);
        renderHotspotList();
    });
    els.hotspotList.addEventListener('click', (e) => {
        const row = e.target.closest('.hotspot-row');
        if (!row) return;
        const hs = state.hotspots.find((h) => h.placeKey === row.dataset.placeKey);
        if (!hs) return;

        state.selectedPlates = new Set(hs.vehicles.map((v) => v.plate));
        recomputeAndRender({ autoFitMap: false });
        mapCtrl.focusPlace(hs.placeKey, hs.lat, hs.lng);
        if (window.innerWidth < 768) toggleMobileMap(true);
    });

    // 共現偵測參數與共現車組點擊
    [els.coTimeMin, els.coDistMeter, els.coMinCars].forEach((input) => {
        input.addEventListener('change', () => {
            state.coTimeMin = Math.max(1, parseInt(els.coTimeMin.value, 10) || 10);
            state.coDistMeter = Math.max(0, parseInt(els.coDistMeter.value, 10) || 0);
            state.coMinCars = Math.max(2, parseInt(els.coMinCars.value, 10) || 2);
            savePreferences();
            state.cooccurrences = Analyzer.detectCooccurrences(
                state.filteredRecords,
                { maxMinutes: state.coTimeMin, maxMeters: state.coDistMeter, minVehicles: state.coMinCars },
                state.colorMap
            );
            state.cooccurPairs = Analyzer.summarizeCooccurPairs(state.cooccurrences, state.colorMap, state);
            renderTabBadges();
            renderCooccurPairs();
            renderCooccurList();
            renderMapAndLegend(false);
        });
    });

    els.cooccurPairsBox.addEventListener('click', (e) => {
        const item = e.target.closest('.pair-item[data-pair-key]');
        if (!item) return;
        const pair = state.cooccurPairs.find((p) => p.key === item.dataset.pairKey);
        if (!pair) return;
        const eventPlaceKeys = pair.events.map((ev) => ev.placeKey);
        const pairLabel = pair.plates.join(' + ');
        const pairCount = pair.eventCount;

        state.selectedPlates = new Set(pair.plates);
        recomputeAndRender({ autoFitMap: false });
        mapCtrl.highlightPlaces(eventPlaceKeys);
        if (window.innerWidth < 768) toggleMobileMap(true);
        showToast(`共現比對：${pairLabel}（${pairCount} 次共現）`);
    });

    els.cooccurList.addEventListener('click', (e) => {
        const row = e.target.closest('.cooccur-row');
        if (!row) return;
        const ev = state.cooccurrences.find((item) => item.id === row.dataset.coId);
        if (!ev) return;
        const targetPlaceKey = ev.placeKey;
        const targetLat = ev.lat;
        const targetLng = ev.lng;
        const targetPlates = ev.plates.slice();

        state.selectedPlates = new Set(targetPlates);
        recomputeAndRender({ autoFitMap: false });
        mapCtrl.focusPlace(targetPlaceKey, targetLat, targetLng);
        if (window.innerWidth < 768) toggleMobileMap(true);
        showToast(`已聚焦共現事件：${targetPlates.join('、')}`);
    });

    // 明細載入更多與點擊定位
    els.recordsList.addEventListener('click', (e) => {
        if (e.target.closest('#btnLoadMoreRecords')) {
            state.recordsLimit += RECORDS_PAGE_SIZE;
            renderRecordsList();
            return;
        }
        const row = e.target.closest('.record-row');
        if (!row) return;
        const plate = row.dataset.recPlate;
        const targetPlaceKey = row.dataset.placeKey;
        const targetLat = parseFloat(row.dataset.lat);
        const targetLng = parseFloat(row.dataset.lng);
        if (!state.selectedPlates.has(plate)) {
            state.selectedPlates.add(plate);
            recomputeAndRender({ autoFitMap: false });
        }
        mapCtrl.focusPlace(targetPlaceKey, targetLat, targetLng);
        if (window.innerWidth < 768) toggleMobileMap(true);
    });

    // 地圖控制項
    els.chkShowTrack.addEventListener('change', () => {
        state.showTrack = els.chkShowTrack.checked;
        savePreferences();
        renderMapAndLegend(false);
    });
    els.chkHotspotSize.addEventListener('change', () => {
        state.showHotspotSize = els.chkHotspotSize.checked;
        savePreferences();
        renderMapAndLegend(false);
    });
    els.chkSoftTiles.addEventListener('change', () => {
        state.softTiles = els.chkSoftTiles.checked;
        savePreferences();
        mapCtrl.setSoftTiles(state.softTiles);
    });
    els.basemapSelect.addEventListener('change', () => {
        state.basemap = els.basemapSelect.value;
        savePreferences();
        mapCtrl.setBasemap(state.basemap);
        renderMapMode();
        if (state.basemap !== 'paper') {
            els.offlineBanner.classList.add('hidden');
            showToast('已啟用網路底圖（僅依視窗請求圖磚索引，報表資料不離機）');
        }
    });
    els.btnRetryTiles.addEventListener('click', () => {
        state.basemap = 'nlsc';
        els.basemapSelect.value = 'nlsc';
        els.offlineBanner.classList.add('hidden');
        mapCtrl.setBasemap('nlsc');
        renderMapMode();
    });
    els.btnFitBounds.addEventListener('click', () => mapCtrl.fitBounds());

    // 地圖右上「圖層 ▾」浮動選單開關
    function setLayersPopoverOpen(open) {
        if (!els.mapLayersPopover || !els.btnToggleLayers) return;
        els.mapLayersPopover.classList.toggle('hidden', !open);
        els.btnToggleLayers.classList.toggle('is-open', open);
        els.btnToggleLayers.setAttribute('aria-expanded', String(open));
    }

    if (els.btnToggleLayers) {
        els.btnToggleLayers.addEventListener('click', (e) => {
            e.stopPropagation();
            const isHidden = els.mapLayersPopover.classList.contains('hidden');
            setLayersPopoverOpen(isHidden);
        });
    }

    document.addEventListener('click', (e) => {
        if (!els.mapLayersWrap || !els.mapLayersPopover) return;
        if (!els.mapLayersPopover.classList.contains('hidden') && !els.mapLayersWrap.contains(e.target)) {
            setLayersPopoverOpen(false);
        }
    });

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            setLayersPopoverOpen(false);
        }
    });

    // 底部寬版時間軸一鍵收合／展開（連動地圖尺寸與左側條件摘要列）
    let dockFlashTimer = null;
    function setDockCollapsed(collapsed) {
        if (!els.timelineDock) return;
        els.timelineDock.classList.toggle('is-collapsed', collapsed);
        if (els.leftFilterSummaryAction) {
            els.leftFilterSummaryAction.textContent = collapsed ? '展開 ▴' : '收合 ▾';
        }
        setTimeout(() => mapCtrl.map.invalidateSize(), 30);
        mapCtrl.invalidateSize();
    }

    if (els.btnToggleDock) {
        els.btnToggleDock.addEventListener('click', () => setDockCollapsed(true));
    }

    if (els.dockCollapsedBar) {
        els.dockCollapsedBar.addEventListener('click', () => setDockCollapsed(false));
        els.dockCollapsedBar.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                setDockCollapsed(false);
            }
        });
    }

    if (els.leftFilterSummary) {
        els.leftFilterSummary.addEventListener('click', () => {
            if (!els.timelineDock) return;
            const isCollapsed = els.timelineDock.classList.contains('is-collapsed');
            if (isCollapsed) {
                setDockCollapsed(false);
                els.timelineDock.classList.add('dock-flash');
                clearTimeout(dockFlashTimer);
                dockFlashTimer = setTimeout(() => els.timelineDock.classList.remove('dock-flash'), 420);
            } else {
                setDockCollapsed(true);
            }
        });
    }

    // 側欄收合與手機切換
    els.btnCollapsePane.addEventListener('click', () => {
        els.workspace.classList.toggle('pane-collapsed');
        mapCtrl.invalidateSize();
    });

    function toggleMobileMap(showMap) {
        els.workspace.classList.toggle('mobile-map', showMap);
        els.btnMobileToggleView.textContent = showMap ? '返回清單' : '地圖檢視';
        if (showMap) mapCtrl.invalidateSize();
    }
    els.btnMobileToggleView.addEventListener('click', () => {
        toggleMobileMap(!els.workspace.classList.contains('mobile-map'));
    });

    // 啟動初始化
    initTimeSelects();
    renderMapMode();
    updateTimeBadges();
    renderFilterSummaryBar();
    renderEmptyLists();
})();
