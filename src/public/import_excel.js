/**
 * ECONOVA SHOW — SMART EXCEL / CSV / JSON IMPORT & UNIFIED BANK EDITOR MODAL
 * Uses unified EconovaExcelParser (excel_parser.js) + Obsidian Aurora Glass UI
 * Single-source-of-truth with admin.html (window.questionBank, applyLoadedQuestionBank, loadSlots)
 */

let parsedExcelData = { 10: [], 20: [], 40: [] };
let lastParseReport = null;
let lastImportedFileName = '';
let previewModalMode = 'import'; // 'import' | 'edit_bank'
let currentPage = 1;
const ROWS_PER_PAGE = 50;
let flattenedData = [];

function getExcelAuthHeaders(extra) {
    if (typeof window.getAdminAuthHeaders === 'function') {
        return window.getAdminAuthHeaders(extra || {});
    }
    const headers = Object.assign({}, extra || {});
    const tok = (() => { try { return localStorage.getItem('econovaAuthToken') || ''; } catch (e) { return ''; } })();
    const authPin = sessionStorage.getItem('adminAuth') || '';
    const rPin = new URLSearchParams(window.location.search).get('pin') || sessionStorage.getItem('currentRoomPin') || '';
    if (tok) headers['Authorization'] = 'Bearer ' + tok;
    if (authPin) headers['X-Admin-Pin'] = authPin;
    if (rPin) headers['X-Room-Pin'] = rPin;
    return headers;
}

document.addEventListener('DOMContentLoaded', () => {
    const modalHTML = `
    <div id="excelPreviewModal" style="display:none; position:fixed; inset:0; background:rgba(2,6,23,0.82); backdrop-filter:blur(8px); z-index:9950; justify-content:center; align-items:center; padding:14px;">
        <div style="background:#0b101d; border:1px solid rgba(99,102,241,0.35); box-shadow:0 24px 60px rgba(0,0,0,0.7); width:min(1320px, 96vw); height:min(90vh, 860px); border-radius:16px; display:flex; flex-direction:column; padding:14px 18px; box-sizing:border-box; color:#f1f5f9;">
            <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; margin-bottom:10px; padding-bottom:10px; border-bottom:1px solid rgba(148,163,184,0.16); flex-wrap:wrap;">
                <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap; min-width:0; flex:1;">
                    <h2 id="excelPreviewModalTitle" style="margin:0; border:none; padding:0; font-size:15px; color:#67e8f9; white-space:nowrap;">📊 Preview &amp; Chỉnh Sửa Bộ Đề</h2>
                    <span id="excelStatsChips" style="display:inline-flex; gap:6px; flex-wrap:wrap;"></span>
                </div>
                <div style="display:flex; gap:6px; align-items:center; flex-shrink:0;">
                    <button type="button" class="btn-secondary" onclick="exportPreviewToXlsx()" title="Xuất bộ đề này thành file Excel chuẩn">📤 Xuất .xlsx</button>
                    <button type="button" class="btn-secondary" onclick="document.getElementById('excelPreviewModal').style.display='none'">✕ Đóng</button>
                </div>
            </div>

            <div id="excelDetectBanner" style="display:none; margin-bottom:10px; padding:8px 12px; border-radius:10px; background:rgba(6,182,212,0.1); border:1px solid rgba(6,182,212,0.32); font-size:12px; color:#bae6fd; line-height:1.45;"></div>

            <div style="margin-bottom:10px; display:flex; align-items:center; gap:7px; flex-wrap:wrap; background:rgba(8,12,22,0.75); padding:8px 10px; border-radius:10px; border:1px solid rgba(148,163,184,0.15);">
                <button type="button" id="btnPreviewApplyNow" class="btn-blue" onclick="applyParsedImmediately()" style="padding:7px 13px;">⚡ NẠP DÙNG NGAY</button>
                <button type="button" class="btn-green" onclick="saveParsedData('draft')" style="padding:7px 11px;">💾 Lưu Nháp</button>
                <div style="width:1px; height:24px; background:rgba(148,163,184,0.22); margin:0 2px;"></div>
                <select id="previewSaveSlot" style="width:auto; min-width:170px; max-width:290px; margin:0; padding:6px 9px;">
                    <option value="1">Đề 1</option><option value="2">Đề 2</option><option value="3">Đề 3</option>
                    <option value="4">Đề 4</option><option value="5">Đề 5</option><option value="6">Đề 6</option>
                    <option value="__new_custom__">➕ Tạo bộ đề mới (Tùy chỉnh)</option>
                </select>
                <input type="text" id="previewSaveName" placeholder="Tên bộ đề (VD: Vòng Chung Kết)" maxlength="140" style="flex:1; min-width:170px; margin:0; padding:6px 10px;">
                <button type="button" id="btnPreviewSaveOfficial" class="btn-orange" onclick="saveParsedData('official')" style="padding:7px 13px;">💾 Lưu Lên Server</button>
            </div>

            <div style="flex:1; overflow:auto; background:rgba(8,12,22,0.72); border:1px solid rgba(148,163,184,0.16); border-radius:10px;">
                <table style="width:100%; border-collapse:collapse; color:#f1f5f9; font-size:12.5px;" id="previewTable">
                    <thead style="position:sticky; top:0; z-index:2; background:#111a2e;">
                        <tr style="text-align:left; border-bottom:1px solid rgba(148,163,184,0.22);">
                            <th style="padding:8px; width:36px; text-align:center;">
                                <input type="checkbox" id="chkAll" onchange="toggleAllRows(this)">
                            </th>
                            <th style="padding:8px; width:108px;">Gói Điểm</th>
                            <th style="padding:8px; width:54px;">STT</th>
                            <th style="padding:8px; min-width:260px;">Câu Hỏi (nhấp để sửa)</th>
                            <th style="padding:8px; min-width:210px;">Đáp Án &amp; Giải Thích</th>
                            <th style="padding:8px; width:170px;">Link Video</th>
                            <th style="padding:8px; width:52px; text-align:center;">Xóa</th>
                        </tr>
                    </thead>
                    <tbody id="previewTbody"></tbody>
                </table>
            </div>

            <div style="margin-top:10px; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
                <div style="display:flex; gap:7px; align-items:center; flex-wrap:wrap;">
                    <button type="button" class="btn-secondary" onclick="addBlankPreviewRow(10)">➕ Thêm câu 10đ</button>
                    <button type="button" class="btn-secondary" onclick="addBlankPreviewRow(20)">➕ Thêm câu 20đ</button>
                    <button type="button" class="btn-secondary" onclick="addBlankPreviewRow(40)">➕ Thêm câu 40đ</button>
                    <button type="button" class="btn-danger-ghost" onclick="deleteSelectedRows()">🗑️ Xóa dòng đã chọn</button>
                </div>
                <div id="paginationControls" style="color:#cbd5e1; display:flex; gap:8px; align-items:center; font-size:12px;"></div>
            </div>
        </div>
    </div>
    `;
    document.body.insertAdjacentHTML('beforeend', modalHTML);

    overrideAdminExcelLogic();
});

function syncPreviewSlotDropdown(preferredSlotId) {
    const sel = document.getElementById('previewSaveSlot');
    if (!sel) return;
    if (typeof window.populateBankSlotSelect === 'function' && Array.isArray(window.savedBankSetsCache) && window.savedBankSetsCache.length > 0) {
        window.populateBankSlotSelect(sel, window.savedBankSetsCache, preferredSlotId);
    } else if (preferredSlotId) {
        const hasOpt = Array.from(sel.options).some(o => o.value === String(preferredSlotId));
        if (hasOpt) sel.value = String(preferredSlotId);
    }
}

function overrideAdminExcelLogic() {
    window.loadExcel = function () {
        const inputEl = document.getElementById('excelFile');
        const file = inputEl && inputEl.files && inputEl.files[0];
        if (!file) {
            alert(typeof t === 'function' ? t('adm_err_excel', window.currentGlobalLang) : 'Chưa chọn file!');
            return;
        }
        if (file.size > 15 * 1024 * 1024) {
            alert('File tải lên quá lớn! Giới hạn dung lượng là 15MB.');
            inputEl.value = '';
            return;
        }

        lastImportedFileName = file.name;
        const lowerName = file.name.toLowerCase();
        const parser = window.EconovaExcelParser;
        if (!parser) {
            alert('Bộ phân tích đề (excel_parser.js) chưa tải xong. Vui lòng tải lại trang!');
            return;
        }

        const reader = new FileReader();
        if (lowerName.endsWith('.json')) {
            reader.onload = function (e) {
                try {
                    const report = parser.parseJsonText(e.target.result);
                    handleParsedReport(report, file.name);
                } catch (err) {
                    alert('Lỗi đọc JSON: ' + err.message);
                }
            };
            reader.readAsText(file, 'utf-8');
        } else if (lowerName.endsWith('.csv') || lowerName.endsWith('.tsv')) {
            reader.onload = function (e) {
                try {
                    const report = parser.parseCsvText(e.target.result);
                    handleParsedReport(report, file.name);
                } catch (err) {
                    alert('Lỗi đọc CSV: ' + err.message);
                }
            };
            reader.readAsText(file, 'utf-8');
        } else {
            reader.onload = function (e) {
                try {
                    if (typeof XLSX === 'undefined') {
                        throw new Error('Thư viện đọc Excel (SheetJS) đang tải, vui lòng thử lại sau vài giây.');
                    }
                    const data = new Uint8Array(e.target.result);
                    const workbook = XLSX.read(data, { type: 'array' });
                    const report = parser.parseWorkbook(workbook, XLSX);
                    handleParsedReport(report, file.name);
                } catch (err) {
                    alert('Lỗi đọc Excel: ' + err.message);
                }
            };
            reader.readAsArrayBuffer(file);
        }
        inputEl.value = '';
    };

    window.openUnifiedBankEditor = async function () {
        const bank = window.questionBank || { 10: [], 20: [], 40: [] };
        const total = (bank[10]?.length || 0) + (bank[20]?.length || 0) + (bank[40]?.length || 0);
        if (total === 0) {
            if (!confirm('Hiện chưa có câu hỏi nào trong bộ đề hiện tại. Bạn có muốn mở trình soạn thảo để tạo câu hỏi mới thủ công không?')) {
                return;
            }
        }

        previewModalMode = 'edit_bank';
        lastParseReport = null;
        lastImportedFileName = '';

        parsedExcelData = { 10: [], 20: [], 40: [] };
        [10, 20, 40].forEach(pts => {
            const arr = bank[pts] || bank[String(pts)] || [];
            arr.forEach((item, idx) => {
                parsedExcelData[pts].push({
                    id: `edit_${pts}_${idx}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                    stt: item.stt !== undefined && item.stt !== null ? String(item.stt) : String(idx + 1),
                    q: String(item.q || ''),
                    a: String(item.a || ''),
                    vid: String(item.vid || ''),
                    isValid: Boolean(String(item.q || '').trim())
                });
            });
        });

        if (typeof window.loadSlots === 'function' && (!Array.isArray(window.savedBankSetsCache) || window.savedBankSetsCache.length === 0)) {
            await window.loadSlots();
        }

        const currentSlot = (typeof window.activeBankSlotId !== 'undefined' && window.activeBankSlotId) ? String(window.activeBankSlotId) : '';
        const currentName = (typeof window.activeBankName !== 'undefined' && window.activeBankName) ? String(window.activeBankName) : '';
        const isValidSlot = /^[1-6]$/.test(currentSlot) || /^(custom|draft)_[a-zA-Z0-9_-]{1,48}$/.test(currentSlot);

        syncPreviewSlotDropdown(isValidSlot ? currentSlot : '1');
        const nameInput = document.getElementById('previewSaveName');
        if (nameInput) nameInput.value = currentName || (isValidSlot && /^[1-6]$/.test(currentSlot) ? `Đề ${currentSlot}` : '');

        const titleEl = document.getElementById('excelPreviewModalTitle');
        if (titleEl) titleEl.textContent = '✏️ Chỉnh Sửa Ngân Hàng Đề Đang Nạp';
        const btnApply = document.getElementById('btnPreviewApplyNow');
        if (btnApply) btnApply.textContent = '⚡ ÁP DỤNG TẠM';
        const btnSave = document.getElementById('btnPreviewSaveOfficial');
        if (btnSave) btnSave.textContent = '💾 LƯU THAY ĐỔI LÊN SERVER';

        openPreviewModal();
    };

    window.exportCurrentBankToXlsx = function () {
        const bank = window.questionBank;
        if (!bank || ((bank[10]?.length || 0) + (bank[20]?.length || 0) + (bank[40]?.length || 0)) === 0) {
            alert('Hiện chưa có câu hỏi nào được nạp để xuất Excel!');
            return;
        }
        try {
            const rawName = (typeof window.activeBankName !== 'undefined' && window.activeBankName) ? window.activeBankName : 'ECONOVA_Bo_De_Xuat';
            const safeName = String(rawName).trim().replace(/[^\w\sÀ-ỹ\-]/g, '_') + '.xlsx';
            window.EconovaExcelParser.exportQuestionBankToXlsx(bank, safeName, window.XLSX);
        } catch (err) {
            alert('Lỗi xuất Excel: ' + err.message);
        }
    };
}

function handleParsedReport(report, fileName) {
    previewModalMode = 'import';
    lastParseReport = report;
    parsedExcelData = report.questions;

    const titleEl = document.getElementById('excelPreviewModalTitle');
    if (titleEl) titleEl.textContent = '📊 Preview & Chỉnh Sửa Bộ Đề Nhập Vào';
    const btnApply = document.getElementById('btnPreviewApplyNow');
    if (btnApply) btnApply.textContent = '⚡ NẠP DÙNG NGAY';
    const btnSave = document.getElementById('btnPreviewSaveOfficial');
    if (btnSave) btnSave.textContent = '💾 Lưu Lên Server';

    // Luôn cập nhật tên file mới nhập (không giữ tên cũ từ lần import trước!)
    const baseName = String(fileName || '').replace(/\.(xlsx|xls|csv|tsv|json)$/i, '').trim().slice(0, 140);
    const nameInput = document.getElementById('previewSaveName');
    if (nameInput) nameInput.value = baseName;

    checkConflictsBeforePreview();
}

function checkConflictsBeforePreview() {
    fetch('/api/questions', { headers: getExcelAuthHeaders() })
        .then(r => (r.ok ? r.json() : []))
        .then(sets => {
            if (Array.isArray(sets)) {
                window.savedBankSetsCache = sets;
                syncPreviewSlotDropdown();
            } else {
                openPreviewModal();
                return;
            }
            const fetchPromises = sets.filter(s => s.hasData).map(s =>
                fetch(`/api/questions/${encodeURIComponent(s.id)}`, { headers: getExcelAuthHeaders() })
                    .then(r => (r.ok ? r.json() : null))
                    .then(data => data ? { id: s.id, name: s.name, data: data.questions } : null)
                    .catch(() => null)
            );
            Promise.all(fetchPromises).then(results => {
                let conflictName = null;
                const currentStr = JSON.stringify(cleanParsedData(parsedExcelData));
                for (const res of results) {
                    if (res && JSON.stringify(cleanParsedData(res.data || {})) === currentStr) {
                        conflictName = res.name;
                        break;
                    }
                }
                if (conflictName && lastParseReport) {
                    lastParseReport.warnings = [
                        `Lưu ý: Nội dung trùng khớp hoàn toàn với bộ đề đã lưu "${conflictName}".`,
                        ...(lastParseReport.warnings || [])
                    ];
                }
                openPreviewModal();
            });
        })
        .catch(() => openPreviewModal());
}

function cleanParsedData(data) {
    const clone = { 10: [], 20: [], 40: [] };
    for (const pts of [10, 20, 40]) {
        const list = (data && (data[pts] || data[String(pts)])) || [];
        list.forEach((item, idx) => {
            if (!item || typeof item !== 'object') return;
            const q = String(item.q || '').replace(/\r\n/g, '\n').trim();
            const a = String(item.a || '').replace(/\r\n/g, '\n').trim();
            const vid = String(item.vid || '').trim();
            if (!q && !a && !vid) return;
            clone[pts].push({
                stt: item.stt !== undefined && item.stt !== null && String(item.stt).trim() !== '' ? item.stt : (idx + 1),
                q,
                a,
                vid
            });
        });
    }
    return clone;
}

function renderDetectBanner() {
    const banner = document.getElementById('excelDetectBanner');
    const chips = document.getElementById('excelStatsChips');
    const c10 = (parsedExcelData[10] || []).length;
    const c20 = (parsedExcelData[20] || []).length;
    const c40 = (parsedExcelData[40] || []).length;
    const total = c10 + c20 + c40;

    if (chips) {
        chips.innerHTML = `
            <span class="eco-chip" style="color:#6ee7b7; border-color:rgba(16,185,129,0.45);">10đ: ${c10}</span>
            <span class="eco-chip" style="color:#a5b4fc; border-color:rgba(99,102,241,0.45);">20đ: ${c20}</span>
            <span class="eco-chip" style="color:#fda4af; border-color:rgba(244,63,94,0.45);">40đ: ${c40}</span>
            <span class="eco-chip" style="color:#fcd34d;">Tổng: ${total} câu</span>
        `;
    }

    if (!banner) return;
    if (previewModalMode === 'edit_bank') {
        const activeLabel = (typeof window.activeBankName !== 'undefined' && window.activeBankName) ? window.activeBankName : 'Bộ đề đang nạp';
        banner.innerHTML = `<div>✏️ <b>Chế độ chỉnh sửa trực tiếp:</b> Đang mở bộ đề <b>${escapeHtml(activeLabel)}</b>. Bạn có thể sửa nội dung nhiều dòng, đổi gói điểm, thêm/xoá câu rồi bấm <b>💾 LƯU THAY ĐỔI LÊN SERVER</b> để cập nhật vĩnh viễn.</div>`;
        banner.style.display = 'block';
        return;
    }
    if (!lastParseReport) {
        banner.style.display = 'none';
        return;
    }

    let html = `<div>🎯 <b>Tự động nhận diện bố cục:</b> ${escapeHtml(lastParseReport.strategyLabel || 'Chuẩn Econova')} ${lastImportedFileName ? `<span style="color:#94a3b8;">(${escapeHtml(lastImportedFileName)})</span>` : ''}</div>`;
    const warns = lastParseReport.warnings || [];
    if (warns.length > 0) {
        const previewWarns = warns.slice(0, 4).map(w => `• ${escapeHtml(w)}`).join('<br>');
        const extra = warns.length > 4 ? `<br>• ...và ${warns.length - 4} cảnh báo khác` : '';
        html += `<div style="margin-top:5px; color:#fcd34d; font-size:11.5px;">⚠️ ${previewWarns}${extra}</div>`;
    }
    banner.innerHTML = html;
    banner.style.display = 'block';
}

function openPreviewModal() {
    currentPage = 1;
    updateFlattenedData();
    renderDetectBanner();
    renderPreviewTable();
    document.getElementById('excelPreviewModal').style.display = 'flex';
}

function updateFlattenedData() {
    flattenedData = [];
    for (const pts of [10, 20, 40]) {
        for (const item of (parsedExcelData[pts] || [])) {
            item.isValid = Boolean(String(item.q || '').trim());
            flattenedData.push({ ...item, pts });
        }
    }
}

function renderPreviewTable() {
    const tbody = document.getElementById('previewTbody');
    if (!tbody) return;
    tbody.innerHTML = '';

    const start = (currentPage - 1) * ROWS_PER_PAGE;
    const end = start + ROWS_PER_PAGE;
    const pageData = flattenedData.slice(start, end);

    if (pageData.length === 0) {
        tbody.innerHTML = `<tr><td colspan="7" style="padding:24px; text-align:center; color:#94a3b8;">Chưa có câu hỏi nào. Bấm <b>➕ Thêm câu</b> ở góc dưới để thêm câu hỏi mới.</td></tr>`;
    }

    pageData.forEach(item => {
        const errStyle = item.isValid ? '' : 'background:rgba(244,63,94,0.18);';
        const rowHtml = `
            <tr style="border-bottom:1px solid rgba(148,163,184,0.14); ${errStyle}" data-id="${escapeHtml(item.id)}" data-pts="${item.pts}">
                <td style="padding:6px; text-align:center;"><input type="checkbox" class="row-chk" value="${escapeHtml(item.id)}"></td>
                <td style="padding:6px;">
                    <select onchange="moveRowPoints('${escapeHtml(item.id)}', ${item.pts}, parseInt(this.value, 10))" style="margin:0; padding:4px 6px; font-size:11.5px; font-weight:700;">
                        <option value="10" ${item.pts === 10 ? 'selected' : ''}>🟢 10 điểm</option>
                        <option value="20" ${item.pts === 20 ? 'selected' : ''}>🔵 20 điểm</option>
                        <option value="40" ${item.pts === 40 ? 'selected' : ''}>🔴 40 điểm</option>
                    </select>
                </td>
                <td style="padding:6px; text-align:center; color:#94a3b8;">${escapeHtml(String(item.stt))}</td>
                <td style="padding:6px;">
                    <textarea rows="2" oninput="editPreviewField('${escapeHtml(item.id)}', ${item.pts}, 'q', this.value)" style="margin:0; padding:5px 7px; font-size:12px; resize:vertical; min-height:42px;">${escapeHtml(item.q)}</textarea>
                </td>
                <td style="padding:6px;">
                    <textarea rows="2" oninput="editPreviewField('${escapeHtml(item.id)}', ${item.pts}, 'a', this.value)" style="margin:0; padding:5px 7px; font-size:12px; resize:vertical; min-height:42px;">${escapeHtml(item.a)}</textarea>
                </td>
                <td style="padding:6px;">
                    <input type="text" value="${escapeHtml(item.vid)}" oninput="editPreviewField('${escapeHtml(item.id)}', ${item.pts}, 'vid', this.value)" placeholder="/videos/..." style="margin:0; padding:5px 7px; font-size:11.5px;">
                </td>
                <td style="padding:6px; text-align:center;">
                    <button type="button" class="btn-danger-ghost" style="padding:4px 7px; font-size:11px;" onclick="deleteSingleRow(${item.pts}, '${escapeHtml(item.id)}')">✕</button>
                </td>
            </tr>
        `;
        tbody.insertAdjacentHTML('beforeend', rowHtml);
    });

    renderDetectBanner();
    renderPagination();
}

window.editPreviewField = function (id, pts, field, val) {
    const item = (parsedExcelData[pts] || []).find(x => x.id === id);
    if (!item) return;
    item[field] = String(val || '').replace(/\r\n/g, '\n');
    item.isValid = Boolean(String(item.q || '').trim());
    const row = document.querySelector(`tr[data-id="${CSS.escape ? CSS.escape(id) : id}"]`);
    if (row) row.style.background = item.isValid ? '' : 'rgba(244,63,94,0.18)';
    updateFlattenedData();
};

window.moveRowPoints = function (id, oldPts, newPts) {
    if (oldPts === newPts) return;
    const idx = (parsedExcelData[oldPts] || []).findIndex(x => x.id === id);
    if (idx === -1) return;
    const [item] = parsedExcelData[oldPts].splice(idx, 1);
    item.stt = String((parsedExcelData[newPts] || []).length + 1);
    parsedExcelData[newPts].push(item);
    updateFlattenedData();
    renderPreviewTable();
};

window.addBlankPreviewRow = function (pts = 10) {
    const bucket = [10, 20, 40].includes(Number(pts)) ? Number(pts) : 10;
    const newId = 'q_new_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    parsedExcelData[bucket].push({
        id: newId,
        stt: String(parsedExcelData[bucket].length + 1),
        q: '',
        a: '',
        vid: '',
        isValid: false
    });
    updateFlattenedData();
    const totalPages = Math.max(1, Math.ceil(flattenedData.length / ROWS_PER_PAGE));
    currentPage = totalPages;
    renderPreviewTable();
};

window.exportPreviewToXlsx = function () {
    try {
        const nameInput = document.getElementById('previewSaveName');
        const safeName = ((nameInput && nameInput.value.trim()) || 'ECONOVA_Bo_De').replace(/[^\w\sÀ-ỹ\-]/g, '_') + '.xlsx';
        window.EconovaExcelParser.exportQuestionBankToXlsx(cleanParsedData(parsedExcelData), safeName, window.XLSX);
    } catch (err) {
        alert('Lỗi xuất Excel: ' + err.message);
    }
};

function escapeHtml(unsafe) {
    if (unsafe === null || unsafe === undefined) return '';
    return String(unsafe)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

function renderPagination() {
    const totalPages = Math.ceil(flattenedData.length / ROWS_PER_PAGE);
    let html = `<span>Trang ${currentPage} / ${totalPages || 1} (Tổng: ${flattenedData.length} câu)</span>`;
    html += `<button type="button" class="btn-secondary" onclick="changePage(-1)" ${currentPage === 1 ? 'disabled' : ''}>◀ Trước</button>`;
    html += `<button type="button" class="btn-secondary" onclick="changePage(1)" ${currentPage === totalPages || totalPages === 0 ? 'disabled' : ''}>Sau ▶</button>`;
    const ctrl = document.getElementById('paginationControls');
    if (ctrl) ctrl.innerHTML = html;
}

window.changePage = function (delta) {
    const totalPages = Math.ceil(flattenedData.length / ROWS_PER_PAGE);
    const newPage = currentPage + delta;
    if (newPage >= 1 && newPage <= totalPages) {
        currentPage = newPage;
        renderPreviewTable();
    }
};

window.toggleAllRows = function (chk) {
    document.querySelectorAll('.row-chk').forEach(c => { c.checked = chk.checked; });
};

window.deleteSingleRow = function (pts, id) {
    parsedExcelData[pts] = (parsedExcelData[pts] || []).filter(item => item.id !== id);
    updateFlattenedData();
    const totalPages = Math.ceil(flattenedData.length / ROWS_PER_PAGE);
    if (currentPage > totalPages && totalPages > 0) currentPage = totalPages;
    renderPreviewTable();
};

window.deleteSelectedRows = function () {
    const checkboxes = document.querySelectorAll('.row-chk:checked');
    if (checkboxes.length === 0) return;
    const idsToDelete = new Set(Array.from(checkboxes).map(c => c.value));
    for (const pts of [10, 20, 40]) {
        parsedExcelData[pts] = (parsedExcelData[pts] || []).filter(item => !idsToDelete.has(item.id));
    }
    const chkAll = document.getElementById('chkAll');
    if (chkAll) chkAll.checked = false;
    updateFlattenedData();
    const totalPages = Math.ceil(flattenedData.length / ROWS_PER_PAGE);
    if (currentPage > totalPages && totalPages > 0) currentPage = totalPages;
    renderPreviewTable();
};

function activateQuestionBankInAdmin(cleanedData, labelName, slotId, isManualSwitch = true) {
    if (typeof window.applyLoadedQuestionBank === 'function') {
        window.applyLoadedQuestionBank(cleanedData, labelName, slotId || '', {
            isManualSwitch: Boolean(isManualSwitch),
            clearServerSlot: !slotId
        });
    } else {
        window.questionBank = cleanedData;
    }
    if (typeof window.socket !== 'undefined' && window.socket && typeof window.socket.emit === 'function') {
        if (lastParseReport && Array.isArray(lastParseReport.tiebreak) && lastParseReport.tiebreak.length > 0) {
            window.socket.emit('tieBreakConfigure', { questions: lastParseReport.tiebreak });
        }
    }
}

window.applyParsedImmediately = function () {
    const cleanedData = cleanParsedData(parsedExcelData);
    const total = cleanedData[10].length + cleanedData[20].length + cleanedData[40].length;
    if (total === 0) {
        alert('Chưa có câu hỏi nào để nạp!');
        return;
    }
    const label = (document.getElementById('previewSaveName')?.value.trim()) || lastImportedFileName || 'Bộ đề vừa chỉnh sửa';
    const keepSlot = (previewModalMode === 'edit_bank' && window.activeBankSlotId) ? window.activeBankSlotId : '';
    activateQuestionBankInAdmin(cleanedData, label, keepSlot, previewModalMode !== 'edit_bank');
    document.getElementById('excelPreviewModal').style.display = 'none';
    if (typeof window.showAdminToast === 'function') {
        window.showAdminToast(`Đã áp dụng ${total} câu hỏi "${label}" vào phiên hiện tại!`, 'success', 3400);
    } else {
        alert(`Đã nạp trực tiếp ${total} câu hỏi vào trận đấu!`);
    }
};

window.saveParsedData = async function (type) {
    const cleanedData = cleanParsedData(parsedExcelData);
    const total = cleanedData[10].length + cleanedData[20].length + cleanedData[40].length;
    if (total === 0) {
        alert('Bộ đề đang trống, chưa có câu hỏi nào để lưu!');
        return;
    }

    const hasInvalid = flattenedData.some(item => !item.isValid);
    if (hasInvalid) {
        if (!confirm('Cảnh báo: Có dòng bị thiếu nội dung câu hỏi (tô đỏ). Những dòng trống hoàn toàn sẽ bị bỏ qua. Bạn vẫn muốn lưu chứ?')) {
            return;
        }
    }

    const nameInput = document.getElementById('previewSaveName');
    const slotSelect = document.getElementById('previewSaveSlot');
    let setIdStr = '';
    let name = '';
    let isNewTarget = false;

    if (type === 'draft') {
        setIdStr = 'draft_' + Date.now();
        isNewTarget = true;
        name = (nameInput?.value.trim()) || `Bản Nháp ${new Date().toLocaleString('vi-VN', { day:'2-digit', month:'2-digit', hour:'2-digit', minute:'2-digit' })}`;
    } else {
        const chosen = slotSelect ? String(slotSelect.value || '1') : '1';
        if (chosen === '__new_custom__') {
            setIdStr = 'custom_' + Date.now();
            isNewTarget = true;
            name = (nameInput?.value.trim()) || `Bộ đề tùy chỉnh ${new Date().toLocaleString('vi-VN', { day:'2-digit', month:'2-digit', hour:'2-digit', minute:'2-digit' })}`;
        } else {
            setIdStr = chosen;
            name = (nameInput?.value.trim()) || (/^[1-6]$/.test(setIdStr)
                ? ((typeof t === 'function' ? t('adm_save_name_prefix', window.currentGlobalLang) : 'Đề ') + setIdStr)
                : 'Bộ đề tùy chỉnh');
        }
    }

    // Hỏi xác nhận rõ ràng nếu lưu đè lên một slot KHÁC đang có dữ liệu
    const curActive = (typeof window.activeBankSlotId !== 'undefined') ? String(window.activeBankSlotId || '') : '';
    if (!isNewTarget && setIdStr !== curActive && Array.isArray(window.savedBankSetsCache)) {
        const existing = window.savedBankSetsCache.find(s => String(s.id) === setIdStr && s.hasData);
        if (existing) {
            const cnt = existing.totalCount || ((existing.count10||0)+(existing.count20||0)+(existing.count40||0));
            const ok = confirm(`Vị trí "${existing.name}" hiện đang chứa ${cnt} câu hỏi.\nBạn có chắc chắn muốn GHI ĐÈ bằng bộ đề "${name}" (${total} câu) không?`);
            if (!ok) return;
        }
    }

    try {
        const resp = await fetch(`/api/questions/${encodeURIComponent(setIdStr)}`, {
            method: 'POST',
            headers: getExcelAuthHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({ name, questions: cleanedData })
        });
        const payload = await resp.json().catch(() => ({}));
        if (!resp.ok || payload.error) {
            throw new Error(payload.error || `Không thể lưu bộ đề (HTTP ${resp.status})`);
        }

        const savedName = payload.name || name;
        document.getElementById('excelPreviewModal').style.display = 'none';
        activateQuestionBankInAdmin(cleanedData, savedName, setIdStr, previewModalMode !== 'edit_bank');
        if (typeof window.loadSlots === 'function') {
            await window.loadSlots(setIdStr);
        }
        if (typeof window.showAdminToast === 'function') {
            window.showAdminToast(`Lưu thành công bộ đề "${savedName}" (${total} câu)!`, 'success', 3400);
        } else {
            alert(`Lưu thành công bộ đề "${savedName}"!`);
        }
    } catch (e) {
        const msg = 'Lỗi khi lưu bộ đề: ' + e.message;
        if (typeof window.showAdminToast === 'function') window.showAdminToast(msg, 'error', 4500);
        alert(msg);
    }
};
