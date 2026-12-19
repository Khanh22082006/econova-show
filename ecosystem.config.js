const fs = require('fs');
const path = require('path');

// Load optional .env file from repo root without extra dependencies
function loadEnvFile(envPath) {
    const out = {};
    try {
        if (fs.existsSync(envPath)) {
            const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
            for (const raw of lines) {
                const line = raw.trim();
                if (!line || line.startsWith('#')) continue;
                const eq = line.indexOf('=');
                if (eq === -1) continue;
                const key = line.slice(0, eq).trim();
                let val = line.slice(eq + 1).trim();
                if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
                    val = val.slice(1, -1);
                }
                if (key) out[key] = val;
            }
        }
    } catch (e) {}
    return out;
}

const fileEnv = loadEnvFile(path.join(__dirname, '.env'));

module.exports = {
    apps: [
        {
            name: 'econova-show',
            script: 'src/server.js',
            cwd: __dirname,
            // IMPORTANT: Must stay 'fork' with 1 instance because Socket.IO room state lives in RAM
            exec_mode: 'fork',
            instances: 1,
            autorestart: true,
            watch: false,
            max_memory_restart: '512M',
            env: {
                NODE_ENV: 'production',
                HOST: '127.0.0.1',
                PORT: '39281',
                ECONOVA_USER_DATA: '/var/www/econova-data',
                MAX_ACTIVE_ROOMS: '500',
                ...fileEnv
            }
        }
    ]
};
