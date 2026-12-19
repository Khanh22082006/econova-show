// App theme state management

var currentTheme = 'default';
let packageTimeout = null;

function getSocketClient() {
    // Reuse existing socket initialized by the page to avoid duplicate connections
    if (window.socket) return window.socket;
    return null;
}

const socketClient = getSocketClient();

function showThemeGraphics(theme) {
    hideAllThemeElements();
    clearThemeQuestionText(theme);
    
    if (theme === 'default') {
        const qGrid = document.getElementById('qGrid');
        if (qGrid) qGrid.style.display = 'flex';
    } else if (theme === 'ascend_2026') {
        const qGrid = document.getElementById('qGrid');
        if (qGrid) qGrid.style.display = 'flex';
    } else if (theme === 'v3') {
        const qGrid = document.getElementById('qGrid');
        if (qGrid) qGrid.style.display = 'flex';
    }
}

function showThemeQuestionBox(theme) {
    hideAllThemeElements();
    clearThemeQuestionText(theme);
    
    if (theme === 'default') {
        const defQBox = document.getElementById('defaultQBox');
        const defQArea = document.getElementById('defaultQuestionArea');
        if (defQBox) defQBox.style.display = 'flex';
        if (defQArea) defQArea.style.display = 'flex';
    } else if (theme === 'ascend_2026') {
        const ascendQBox = document.getElementById('ascendQBox');
        const ascendQArea = document.getElementById('ascendQuestionArea');
        if (ascendQBox) ascendQBox.style.display = 'flex';
        if (ascendQArea) ascendQArea.style.display = 'flex';
    } else if (theme === 'v3') {
        const v3Master = document.getElementById('v3MasterContainer');
        if (v3Master) v3Master.style.display = 'block';
    }
}

function applyThemeState(state) {
    currentTheme = state.settings ? state.settings.theme || 'default' : 'default';
    setThemeClass(currentTheme);
    
    const hasPackage = Boolean(state.lockedPackage || state.pendingPackage);
    const hasQuestion = Boolean(state.currentQuestion && state.currentQuestion.active);

    if (hasPackage) {
        showThemeGraphics(currentTheme);
        clearTimeout(packageTimeout);
        return;
    }

    if (hasQuestion) {
        showThemeQuestionBox(currentTheme);
        clearTimeout(packageTimeout);
        return;
    }

    hideAllThemeElements();
    clearThemeQuestionText(currentTheme);
}

function showQuestionAfterPackageClosed(theme) {
    clearTimeout(packageTimeout);
    packageTimeout = setTimeout(() => {
        showThemeQuestionBox(theme);
    }, 1000);
}

if (socketClient) {
    // NOTE: updateState handler delegated to screen.html to avoid race conditions / double listeners
    // socketClient.on('updateState', (state) => { applyThemeState(state); });
    
    socketClient.on('showPackageClosed', () => {
        showQuestionAfterPackageClosed(currentTheme);
    });
    
    // NOTE: Timer handlers delegated to screen.html to avoid race conditions
}
