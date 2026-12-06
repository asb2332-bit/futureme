window.guestDraft = (() => {
  const database = "futureme";
  const store = "guest_drafts";
  const key = "current";
  function open() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(database, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(store);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }
  async function withStore(mode, action) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(store, mode);
      const request = action(transaction.objectStore(store));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
      transaction.oncomplete = () => db.close();
      transaction.onerror = () => reject(transaction.error);
    });
  }
  return {
    load: () => withStore("readonly", (drafts) => drafts.get(key)),
    save: (draft) => withStore("readwrite", (drafts) => drafts.put(draft, key)),
    clear: () => withStore("readwrite", (drafts) => drafts.delete(key))
  };
})();
