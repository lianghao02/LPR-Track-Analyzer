/* 車行軌跡手帳 — Leaflet 地圖點位、同廊道流向聚合（粗細分級）、微弧分道與稀疏代表性箭頭 */
(function (root) {
    'use strict';

    const NLSC_URL = 'https://wmts.nlsc.gov.tw/wmts/EMAP/default/GoogleMapsCompatible/{z}/{y}/{x}';
    const OSM_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
    const TRIP_GAP_MS = 45 * 60 * 1000; // 超過 45 分鐘自動切分下一趟次，不硬拉假直線
    const CURVE_STEPS = 16; // 二次貝茲插值段數
    const MAX_ARROW_PLATES = 3; // 單車與最多 3 車比對皆顯示代表性方向箭頭
    const METERS_PER_DEG_LAT = 111320;

    function escapeHtml(str) {
        return String(str ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function angleDiffDeg(a, b) {
        let d = Math.abs(a - b) % 360;
        if (d > 180) d = 360 - d;
        return d;
    }

    /**
     * 判斷兩處所間的跨點連線是否與其他同路段處所幾乎共線；
     * 若中間有處所落在同一條廊道直線範圍內（垂直偏移 <= 180m 且 <= 12% 長度），
     * 則自動收斂拆解為沿路主幹子段，避免跳點長弦與逐點路段疊成蜘蛛網。
     */
    function expandCollinearCorridor(fromKey, toKey, spotMap, candidateKeys) {
        const sA = spotMap.get(fromKey);
        const sB = spotMap.get(toKey);
        if (!sA || !sB || fromKey === toKey) return [fromKey, toKey];

        const cosLat = Math.max(0.2, Math.cos((((sA.lat + sB.lat) / 2) * Math.PI) / 180));
        const dxAB = (sB.lng - sA.lng) * cosLat * METERS_PER_DEG_LAT;
        const dyAB = (sB.lat - sA.lat) * METERS_PER_DEG_LAT;
        const distAB = Math.hypot(dxAB, dyAB);
        if (distAB < 240) return [fromKey, toKey];

        const maxPerpM = Math.min(180, distAB * 0.12);
        const ux = dxAB / distAB;
        const uy = dyAB / distAB;

        const mids = [];
        for (const key of candidateKeys) {
            if (key === fromKey || key === toKey) continue;
            const sM = spotMap.get(key);
            if (!sM) continue;

            const dxAM = (sM.lng - sA.lng) * cosLat * METERS_PER_DEG_LAT;
            const dyAM = (sM.lat - sA.lat) * METERS_PER_DEG_LAT;
            const proj = dxAM * ux + dyAM * uy; // 沿 AB 投影距離（公尺）
            const t = proj / distAB;
            if (t < 0.06 || t > 0.94) continue;

            const perp = Math.abs(dxAM * (-uy) + dyAM * ux); // 垂直距離（公尺）
            if (perp <= maxPerpM) {
                mids.push({ key, proj, lat: sM.lat, lng: sM.lng });
            }
        }

        if (mids.length === 0) return [fromKey, toKey];
        mids.sort((a, b) => a.proj - b.proj);

        const chain = [fromKey];
        let lastProj = 0;
        for (const m of mids) {
            if (m.proj - lastProj >= 80 && distAB - m.proj >= 80) {
                chain.push(m.key);
                lastProj = m.proj;
            }
        }
        chain.push(toKey);
        return chain;
    }

    /**
     * 依兩端點與垂直偏移比例產生二次貝茲微弧點列
     */
    function buildCurvedSegment(p1, p2, offsetRatio) {
        if (!offsetRatio) return [p1, p2];

        const midLat = (p1[0] + p2[0]) / 2;
        const midLng = (p1[1] + p2[1]) / 2;
        const cosLat = Math.max(0.2, Math.cos((midLat * Math.PI) / 180));

        const dx = (p2[1] - p1[1]) * cosLat;
        const dy = p2[0] - p1[0];
        const dist = Math.hypot(dx, dy);
        if (dist < 1e-6) return [p1, p2];

        // 行進方向右側單位法向量（90° 順時針）
        const nx = dy / dist;
        const ny = -dx / dist;

        const sign = offsetRatio >= 0 ? 1 : -1;
        const mag = Math.min(0.0036, Math.max(0.00024, dist * Math.abs(offsetRatio)));
        const ctrlLat = midLat + sign * ny * mag;
        const ctrlLng = midLng + (sign * nx * mag) / cosLat;

        const pts = [];
        for (let i = 0; i <= CURVE_STEPS; i++) {
            const t = i / CURVE_STEPS;
            const u = 1 - t;
            const lat = u * u * p1[0] + 2 * u * t * ctrlLat + t * t * p2[0];
            const lng = u * u * p1[1] + 2 * u * t * ctrlLng + t * t * p2[1];
            pts.push([lat, lng]);
        }
        return pts;
    }

    function createMapController(containerId, callbacks) {
        const cb = callbacks || {};
        const mapEl = document.getElementById(containerId);

        const map = L.map(containerId, {
            center: [23.025, 120.235],
            zoom: 12,
            zoomControl: false,
            preferCanvas: true
        });

        L.control.zoom({ position: 'bottomleft' }).addTo(map);

        L.control.scale({ position: 'bottomleft', imperial: false, maxWidth: 90 }).addTo(map);
        const trackLayer = L.layerGroup().addTo(map);
        const arrowLayer = L.layerGroup().addTo(map);
        const markerLayer = L.layerGroup().addTo(map);
        const highlightLayer = L.layerGroup().addTo(map);

        const initialBasemap = cb.initialBasemap || 'paper';
        const initialSoftTiles = cb.softTiles !== undefined ? Boolean(cb.softTiles) : true;
        let currentTileLayer = null;
        let currentBasemap = initialBasemap;
        let tileSuccessCount = 0;
        let tileErrorCount = 0;
        let lastBounds = null;
        let renderedFlows = [];
        let renderedSpotCoords = [];
        const markerByPlaceKey = new Map();

        function setSoftTiles(enabled) {
            mapEl.classList.toggle('soft-tiles', Boolean(enabled));
        }

        function setBasemap(mode) {
            currentBasemap = mode || 'paper';
            tileSuccessCount = 0;
            tileErrorCount = 0;

            if (currentTileLayer) {
                map.removeLayer(currentTileLayer);
                currentTileLayer = null;
            }

            if (currentBasemap === 'paper') {
                mapEl.classList.add('paper-mode');
                return;
            }

            mapEl.classList.remove('paper-mode');
            const url = currentBasemap === 'osm' ? OSM_URL : NLSC_URL;
            const attribution =
                currentBasemap === 'osm'
                    ? '&copy; OpenStreetMap'
                    : '&copy; 內政部國土測繪中心 (NLSC)';

            currentTileLayer = L.tileLayer(url, {
                maxZoom: 19,
                attribution
            });

            currentTileLayer.on('tileload', () => {
                tileSuccessCount++;
                if (typeof cb.onTilesOnline === 'function') cb.onTilesOnline();
            });

            currentTileLayer.on('tileerror', (ev) => {
                if (currentBasemap === 'osm' && typeof tileFallbackUrl === 'function') {
                    const fallback = tileFallbackUrl(ev);
                    if (fallback) {
                        ev.tile.src = fallback;
                        return;
                    }
                }
                tileErrorCount++;
                if (tileSuccessCount === 0 && tileErrorCount >= 4) {
                    setBasemap('paper');
                    if (typeof cb.onTilesOffline === 'function') cb.onTilesOffline();
                }
            });

            currentTileLayer.addTo(map);
        }

        /**
         * 依螢幕像素距離與空間防重疊原則繪製「代表性方向箭頭」：
         * - 優先保留通行次數最多的主幹道方向
         * - 短於 54px 不放；一般聚合路段僅中點 1 顆，超長幹線（> 340px）最多 2 顆
         * - 自動避開處所圓心（26px）、鄰近任意箭頭（26px）與鄰近同向同色箭頭（72px）
         */
        function redrawArrows() {
            arrowLayer.clearLayers();
            if (!renderedFlows.length) return;

            const spotPxList = renderedSpotCoords.map((c) => map.latLngToLayerPoint(L.latLng(c[0], c[1])));
            const placed = [];

            // 主幹道（通行次數多）優先決定代表箭頭位置
            const orderedFlows = renderedFlows.slice().sort((a, b) => b.count - a.count);

            for (const flow of orderedFlows) {
                const pts = flow.points;
                if (!pts || pts.length < 2) continue;

                const pxPts = pts.map((p) => map.latLngToLayerPoint(L.latLng(p[0], p[1])));
                const cum = [0];
                for (let i = 1; i < pxPts.length; i++) {
                    const d = Math.hypot(pxPts[i].x - pxPts[i - 1].x, pxPts[i].y - pxPts[i - 1].y);
                    cum.push(cum[i - 1] + d);
                }
                const totalPx = cum[cum.length - 1];
                if (totalPx < 54) continue;

                const targets =
                    totalPx > 340
                        ? [totalPx * 0.34, totalPx * 0.66]
                        : [totalPx * 0.5];

                const arrowSize = flow.weight >= 5 ? 18 : 15;
                const half = arrowSize / 2;

                for (const targetDist of targets) {
                    let idx = 0;
                    while (idx < cum.length - 2 && cum[idx + 1] < targetDist) {
                        idx++;
                    }
                    const segLen = cum[idx + 1] - cum[idx];
                    const ratio = segLen > 1e-6 ? (targetDist - cum[idx]) / segLen : 0.5;
                    const pA = pxPts[idx];
                    const pB = pxPts[idx + 1];
                    const posX = pA.x + (pB.x - pA.x) * ratio;
                    const posY = pA.y + (pB.y - pA.y) * ratio;

                    const dx = pB.x - pA.x;
                    const dy = pB.y - pA.y;
                    if (Math.hypot(dx, dy) < 1e-4) continue;

                    const deg = (Math.atan2(dx, -dy) * 180) / Math.PI;

                    // 避開所有處所圓點中心，避免壓住點位
                    let collidesSpot = false;
                    for (const sp of spotPxList) {
                        if (Math.hypot(posX - sp.x, posY - sp.y) < 26) {
                            collidesSpot = true;
                            break;
                        }
                    }
                    if (collidesSpot) continue;

                    // 空間防重疊去重：鄰近已有箭頭或同方向廊道已標示箭頭即略過
                    let redundant = false;
                    for (const p of placed) {
                        const distPx = Math.hypot(posX - p.x, posY - p.y);
                        if (distPx < 26) {
                            redundant = true;
                            break;
                        }
                        if (
                            distPx < 72 &&
                            p.color === flow.color &&
                            angleDiffDeg(deg, p.deg) <= 35
                        ) {
                            redundant = true;
                            break;
                        }
                    }
                    if (redundant) continue;

                    placed.push({ x: posX, y: posY, deg, color: flow.color });
                    const latLng = map.layerPointToLatLng(L.point(posX, posY));

                    const icon = L.divIcon({
                        className: '',
                        html: `<div class="track-arrow" style="width:${arrowSize}px;height:${arrowSize}px;transform:rotate(${deg.toFixed(1)}deg);color:${escapeHtml(flow.color)}"><svg viewBox="0 0 18 18" width="${arrowSize}" height="${arrowSize}" aria-hidden="true"><path d="M9 1.6L15.4 15.2L9 11.7L2.6 15.2Z" fill="currentColor" stroke="#FFFDF9" stroke-width="2.2" stroke-linejoin="round"/></svg></div>`,
                        iconSize: [arrowSize, arrowSize],
                        iconAnchor: [half, half]
                    });

                    L.marker(latLng, {
                        icon,
                        interactive: false,
                        keyboard: false,
                        zIndexOffset: -40
                    }).addTo(arrowLayer);
                }
            }
        }

        map.on('zoomend', redrawArrows);

        function buildPinIcon(spot, showHotspotSize, isCooccurSpot, roleBadge) {
            const count = spot.records.length;
            const plateList = spot.plateEntries;
            const isMulti = plateList.length > 1;
            const baseSize = showHotspotSize
                ? Math.round(Math.min(44, 24 + Math.log2(count + 1) * 4.6))
                : 26;
            const size = isMulti ? Math.max(30, baseSize) : baseSize;

            let bgStyle = '';
            if (!isMulti) {
                bgStyle = `background:${plateList[0].color};`;
            } else {
                const seg = 360 / plateList.length;
                const stops = plateList.map((p, idx) => {
                    const a0 = Math.round(idx * seg);
                    const a1 = Math.round((idx + 1) * seg);
                    return `${p.color} ${a0}deg ${a1}deg`;
                }).join(', ');
                bgStyle = `background:conic-gradient(${stops});`;
            }

            const label = isMulti ? `${plateList.length}車` : String(count);
            const fontSize = isMulti
                ? (label.length >= 3 ? 9.5 : 10.5)
                : (label.length >= 3 ? 10 : 11);

            const cls = [
                'lpr-pin',
                isMulti ? 'is-multi' : '',
                isCooccurSpot ? 'is-cooccur' : ''
            ].filter(Boolean).join(' ');

            const innerHtml = isMulti
                ? `<span class="pin-paper-core">${escapeHtml(label)}</span>`
                : escapeHtml(label);

            let cornerHtml = '';
            if (roleBadge === 'start') {
                cornerHtml = `<span class="pin-role role-start">起</span>`;
            } else if (roleBadge === 'end') {
                cornerHtml = `<span class="pin-role role-end">終</span>`;
            } else if (roleBadge === 'both') {
                cornerHtml = `<span class="pin-role role-both">起終</span>`;
            }

            return L.divIcon({
                className: '',
                html: `<div class="${cls}" style="width:${size}px;height:${size}px;font-size:${fontSize}px;${bgStyle}">${innerHtml}${cornerHtml}</div>`,
                iconSize: [size, size],
                iconAnchor: [size / 2, size / 2],
                popupAnchor: [0, -(size / 2 + 2)]
            });
        }

        function buildPopupHtml(spot, isSingleCar, seqByRecId) {
            const rowsHtml = spot.records.slice(0, 60).map((rec) => {
                const color = spot.colorMap.get(rec.plate) || '#2B4C6F';
                const seqBadge =
                    isSingleCar && seqByRecId && seqByRecId.has(rec.id)
                        ? `<span style="color:#7C756A;font-size:10.5px;">#${seqByRecId.get(rec.id)}</span>`
                        : '';
                return `
                    <div class="popup-row">
                        <span class="popup-plate">
                            <span class="legend-dot" style="background:${escapeHtml(color)}"></span>
                            ${seqBadge}
                            ${escapeHtml(rec.plate)}
                        </span>
                        <span class="popup-time">${escapeHtml(rec.rocDateTime)}</span>
                    </div>
                `;
            }).join('');

            const moreNote =
                spot.records.length > 60
                    ? `<div class="popup-row" style="color:#787166;justify-content:center;">尚有 ${spot.records.length - 60} 筆未展開…</div>`
                    : '';

            const coordText = `${spot.lat.toFixed(6)}, ${spot.lng.toFixed(6)}`;
            const gmapUrl = `https://www.google.com/maps?q=${spot.lat},${spot.lng}`;

            return `
                <div class="popup-box">
                    <div class="popup-title">${escapeHtml(spot.name)}</div>
                    <div class="popup-coord">座標：${escapeHtml(coordText)}</div>
                    <div class="popup-list">${rowsHtml}${moreNote}</div>
                    <div class="popup-footer">
                        <span style="font-size:11.5px;color:#5C564D;font-weight:600;">
                            共 ${spot.plateEntries.length} 車・${spot.records.length} 次
                        </span>
                        <a class="popup-gmap" href="${escapeHtml(gmapUrl)}" target="_blank" rel="noopener noreferrer" title="於新分頁開啟外部 Google 地圖（會帶入此點經緯度座標）">
                            Google 地圖 ↗
                        </a>
                    </div>
                </div>
            `;
        }

        function renderData(params) {
            const {
                records,
                colorMap,
                showTrack,
                showHotspotSize,
                cooccurPlaceKeys,
                autoFit
            } = params;

            trackLayer.clearLayers();
            arrowLayer.clearLayers();
            markerLayer.clearLayers();
            highlightLayer.clearLayers();
            markerByPlaceKey.clear();
            renderedFlows = [];
            renderedSpotCoords = [];

            const validRecords = (records || []).filter((r) => r.lat !== null && r.lng !== null);
            if (validRecords.length === 0) {
                lastBounds = null;
                return { pointCount: 0, recordCount: 0, tripCount: 0 };
            }

            const distinctPlates = new Set(validRecords.map((r) => r.plate));
            const isSingleCar = distinctPlates.size === 1;
            const showArrows = distinctPlates.size <= MAX_ARROW_PLATES;
            const seqByRecId = new Map();
            let startPlaceKey = null;
            let endPlaceKey = null;

            if (isSingleCar) {
                const ordered = validRecords.slice().sort((a, b) => a.timestamp - b.timestamp);
                ordered.forEach((r, idx) => seqByRecId.set(r.id, idx + 1));
                startPlaceKey = ordered[0].placeKey;
                endPlaceKey = ordered[ordered.length - 1].placeKey;
            }

            // 1. 先依處所群組並算出標準中心座標（讓軌跡線與點位完全對齊，消除微誤差分叉）
            const spotMap = new Map();
            for (const rec of validRecords) {
                let spot = spotMap.get(rec.placeKey);
                if (!spot) {
                    spot = {
                        placeKey: rec.placeKey,
                        name: rec.placeName,
                        latSum: 0,
                        lngSum: 0,
                        records: [],
                        plateCounts: new Map(),
                        colorMap
                    };
                    spotMap.set(rec.placeKey, spot);
                }
                spot.latSum += rec.lat;
                spot.lngSum += rec.lng;
                spot.records.push(rec);
                spot.plateCounts.set(rec.plate, (spot.plateCounts.get(rec.plate) || 0) + 1);
            }

            const allSpotKeys = [];
            for (const spot of spotMap.values()) {
                const avgLat = spot.latSum / spot.records.length;
                const avgLng = spot.lngSum / spot.records.length;
                let rep = spot.records[0];
                let bestD2 = Infinity;
                for (const r of spot.records) {
                    const d2 = (r.lat - avgLat) * (r.lat - avgLat) + (r.lng - avgLng) * (r.lng - avgLng);
                    if (d2 < bestD2) {
                        bestD2 = d2;
                        rep = r;
                    }
                }
                spot.lat = rep.lat;
                spot.lng = rep.lng;
                spot.records.sort((a, b) => a.timestamp - b.timestamp);
                spot.plateEntries = Array.from(spot.plateCounts.entries())
                    .sort((a, b) => b[1] - a[1])
                    .map(([plate, cnt]) => ({
                        plate,
                        count: cnt,
                        color: colorMap.get(plate) || '#2B4C6F'
                    }));
                allSpotKeys.push(spot.placeKey);
                renderedSpotCoords.push([spot.lat, spot.lng]);
            }

            // 2. 繪製「同廊道聚合流向線」：
            //    - 每台車在相同有向路段合併為 1 條線，以線寬（2.2px–8.5px）表達通行次數
            //    - 落於同一廊道上的跳點長弦自動拆解匯入沿線主幹，消除蜘蛛網重疊
            let totalTrips = 0;
            if (showTrack) {
                const byPlate = new Map();
                for (const rec of validRecords) {
                    if (!byPlate.has(rec.plate)) byPlate.set(rec.plate, []);
                    byPlate.get(rec.plate).push(rec);
                }

                // 聚合表：key = `${plate}|${fromKey}->${toKey}`
                const flowMap = new Map();

                for (const [plate, recs] of byPlate.entries()) {
                    recs.sort((a, b) => a.timestamp - b.timestamp);
                    const color = colorMap.get(plate) || '#2B4C6F';

                    const trips = [];
                    let curTrip = [recs[0]];
                    for (let i = 1; i < recs.length; i++) {
                        if (recs[i].timestamp - recs[i - 1].timestamp > TRIP_GAP_MS) {
                            trips.push(curTrip);
                            curTrip = [recs[i]];
                        } else {
                            curTrip.push(recs[i]);
                        }
                    }
                    trips.push(curTrip);
                    totalTrips += trips.length;

                    for (const tripRecs of trips) {
                        // 去除同處所連續重複
                        const stops = [];
                        for (const r of tripRecs) {
                            const prev = stops[stops.length - 1];
                            if (!prev || prev.placeKey !== r.placeKey) {
                                stops.push(r);
                            }
                        }
                        if (stops.length < 2) continue;

                        for (let k = 0; k < stops.length - 1; k++) {
                            const rFrom = stops[k];
                            const rTo = stops[k + 1];
                            const chain = expandCollinearCorridor(
                                rFrom.placeKey,
                                rTo.placeKey,
                                spotMap,
                                allSpotKeys
                            );

                            const nightKey = rFrom.shiftDate || rFrom.dateStr || '';
                            for (let c = 0; c < chain.length - 1; c++) {
                                const fk = chain[c];
                                const tk = chain[c + 1];
                                const fKey = `${plate}|${fk}->${tk}`;
                                let flow = flowMap.get(fKey);
                                if (!flow) {
                                    flow = {
                                        plate,
                                        color,
                                        fromKey: fk,
                                        toKey: tk,
                                        dirKey: `${fk}->${tk}`,
                                        revKey: `${tk}->${fk}`,
                                        count: 0,
                                        nights: new Set()
                                    };
                                    flowMap.set(fKey, flow);
                                }
                                flow.count++;
                                if (nightKey) flow.nights.add(nightKey);
                            }
                        }
                    }
                }

                // 統計每個有向路段有幾台車共用（聚合後每車僅計 1 條，徹底杜絕十幾條扇形網）
                const dirTotalCount = new Map();
                for (const flow of flowMap.values()) {
                    dirTotalCount.set(flow.dirKey, (dirTotalCount.get(flow.dirKey) || 0) + 1);
                }

                // 依通行次數由低到高繪製（粗主幹疊在細支線上方，視覺層級更明確）
                const sortedFlows = Array.from(flowMap.values()).sort((a, b) => a.count - b.count);
                const dirUsedIndex = new Map();

                for (const flow of sortedFlows) {
                    const sFrom = spotMap.get(flow.fromKey);
                    const sTo = spotMap.get(flow.toKey);
                    if (!sFrom || !sTo) continue;

                    const p1 = [sFrom.lat, sFrom.lng];
                    const p2 = [sTo.lat, sTo.lng];
                    const dirCount = dirTotalCount.get(flow.dirKey) || 1;
                    const hasReverse = (dirTotalCount.get(flow.revKey) || 0) > 0;
                    const dirIdx = dirUsedIndex.get(flow.dirKey) || 0;
                    dirUsedIndex.set(flow.dirKey, dirIdx + 1);

                    let offsetRatio = 0;
                    if (hasReverse) {
                        offsetRatio = Math.min(0.28, 0.12 + dirIdx * 0.08);
                    } else if (dirCount > 1) {
                        const centered = dirIdx - (dirCount - 1) / 2;
                        const step = dirCount === 2 ? 0.16 : 0.11;
                        offsetRatio = Math.max(-0.26, Math.min(0.26, centered * step));
                    }

                    const curvedPts = buildCurvedSegment(p1, p2, offsetRatio);
                    const weight = Number(Math.min(8.5, 2.2 + Math.log2(flow.count) * 1.65).toFixed(2));
                    const opacity = Number(Math.min(0.9, 0.64 + Math.log2(flow.count) * 0.065).toFixed(2));
                    const nightText = flow.nights.size > 0 ? `・${flow.nights.size} 晚` : '';

                    L.polyline(curvedPts, {
                        color: flow.color,
                        weight,
                        opacity,
                        lineCap: 'round',
                        lineJoin: 'round',
                        dashArray: showArrows ? null : '6 5'
                    }).bindTooltip(
                        `<strong>${escapeHtml(flow.plate)}</strong>｜共 ${flow.count} 次${nightText}<br>${escapeHtml(sFrom.name)} → ${escapeHtml(sTo.name)}`,
                        { sticky: true }
                    ).addTo(trackLayer);

                    if (showArrows) {
                        renderedFlows.push({
                            points: curvedPts,
                            color: flow.color,
                            count: flow.count,
                            weight
                        });
                    }
                }
            }

            // 3. 繪製處所點位
            const latlngList = [];
            for (const spot of spotMap.values()) {
                let roleBadge = null;
                if (isSingleCar) {
                    if (spot.placeKey === startPlaceKey && spot.placeKey === endPlaceKey) {
                        roleBadge = 'both';
                    } else if (spot.placeKey === startPlaceKey) {
                        roleBadge = 'start';
                    } else if (spot.placeKey === endPlaceKey) {
                        roleBadge = 'end';
                    }
                }

                const isCooccur = cooccurPlaceKeys && cooccurPlaceKeys.has(spot.placeKey);
                const icon = buildPinIcon(spot, showHotspotSize, isCooccur, roleBadge);
                const marker = L.marker([spot.lat, spot.lng], {
                    icon,
                    zIndexOffset: roleBadge ? 420 : (spot.plateEntries.length > 1 ? 300 : spot.records.length * 2)
                });

                const seqHint =
                    isSingleCar && spot.records.length > 0
                        ? `<br>經過順序：${spot.records.slice(0, 6).map((r) => `#${seqByRecId.get(r.id)}`).join(' → ')}${spot.records.length > 6 ? '…' : ''}`
                        : '';
                marker.bindTooltip(
                    `<strong>${escapeHtml(spot.name)}</strong><br>${spot.plateEntries.length} 車・${spot.records.length} 次${seqHint}`,
                    { direction: 'top', offset: [0, -10] }
                );
                marker.bindPopup(() => buildPopupHtml(spot, isSingleCar, seqByRecId), {
                    maxWidth: 320,
                    autoPanPaddingTopLeft: L.point(24, 112),
                    autoPanPaddingBottomRight: L.point(24, 36)
                });
                marker.plates = new Set(spot.records.map(r => r.plate));
                marker.addTo(markerLayer);

                markerByPlaceKey.set(spot.placeKey, marker);
                latlngList.push([spot.lat, spot.lng]);
            }

            lastBounds = L.latLngBounds(latlngList);
            if (autoFit && lastBounds.isValid()) {
                fitBounds();
            }

            redrawArrows();

            return { pointCount: spotMap.size, recordCount: validRecords.length, tripCount: totalTrips };
        }

        function fitBounds() {
            if (!lastBounds || !lastBounds.isValid()) return;
            map.fitBounds(lastBounds, {
                // 快速逐車切換時，避免前一次縮放動畫蓋過最新的顯示範圍。
                animate: false,
                padding: [56, 56],
                maxZoom: 16
            });
        }

        function highlightPlate(plate) {
            for (const marker of markerByPlaceKey.values()) {
                const match = plate && marker.plates.has(plate);
                marker.setOpacity(plate && !match ? 0.35 : 1);
                const element = marker.getElement();
                if (element) element.classList.toggle('highlighted-pin', Boolean(match));
            }
        }

        function focusPlace(placeKey, lat, lng) {
            highlightLayer.clearLayers();
            const marker = markerByPlaceKey.get(placeKey);
            if (marker) {
                const pos = marker.getLatLng();
                map.setView(pos, Math.max(map.getZoom(), 15), { animate: true });
                L.circleMarker(pos, {
                    radius: 26,
                    color: '#B04136',
                    weight: 2.5,
                    fillColor: '#B04136',
                    fillOpacity: 0.14
                }).addTo(highlightLayer);
                setTimeout(() => marker.openPopup(), 200);
                return true;
            }
            if (Number.isFinite(lat) && Number.isFinite(lng)) {
                map.setView([lat, lng], 15, { animate: true });
                L.circleMarker([lat, lng], {
                    radius: 22,
                    color: '#B04136',
                    weight: 2.5,
                    fillColor: '#B04136',
                    fillOpacity: 0.16
                }).addTo(highlightLayer);
                return true;
            }
            return false;
        }

        function highlightPlaces(placeKeys) {
            highlightLayer.clearLayers();
            const boundsList = [];
            for (const key of placeKeys || []) {
                const marker = markerByPlaceKey.get(key);
                if (!marker) continue;
                const pos = marker.getLatLng();
                L.circleMarker(pos, {
                    radius: 24,
                    color: '#B04136',
                    weight: 2.5,
                    fillColor: '#B04136',
                    fillOpacity: 0.16
                }).addTo(highlightLayer);
                boundsList.push(pos);
            }
            if (boundsList.length > 0) {
                map.fitBounds(L.latLngBounds(boundsList), { padding: [64, 64], maxZoom: 15 });
            }
        }

        function invalidateSize() {
            setTimeout(() => {
                map.invalidateSize();
                redrawArrows();
            }, 260);
        }

        setBasemap(initialBasemap);
        setSoftTiles(initialSoftTiles);

        return {
            map,
            setBasemap,
            setSoftTiles,
            renderData,
            fitBounds,
            focusPlace,
            highlightPlaces,
            highlightPlate,
            invalidateSize
        };
    }

    root.LPRMap = {
        createMapController,
        escapeHtml
    };
})(typeof window !== 'undefined' ? window : globalThis);
