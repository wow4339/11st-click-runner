const fs = require('node:fs/promises');
const path = require('node:path');

function createProgressStore(baseDir) {
  const progressPath = path.join(baseDir, 'progress.json');

  async function ensureDir() {
    await fs.mkdir(baseDir, { recursive: true });
  }

  async function loadProgress() {
    try {
      const raw = await fs.readFile(progressPath, 'utf8');
      return JSON.parse(raw);
    } catch (error) {
      if (error && error.code === 'ENOENT') {
        return null;
      }

      throw error;
    }
  }

  async function saveProgress(progress) {
    await ensureDir();
    await fs.writeFile(progressPath, JSON.stringify(progress, null, 2), 'utf8');
  }

  async function clearProgress() {
    try {
      await fs.unlink(progressPath);
    } catch (error) {
      if (!error || error.code !== 'ENOENT') {
        throw error;
      }
    }
  }

  return {
    progressPath,
    loadProgress,
    saveProgress,
    clearProgress,
  };
}

module.exports = {
  createProgressStore,
};
