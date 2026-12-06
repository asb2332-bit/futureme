document.addEventListener("submit", (event) => {
  const form = event.target;
  if (!(form instanceof HTMLFormElement) || form.getAttribute("action") !== "/logout" || form.dataset.clearingDraft) return;

  event.preventDefault();
  form.dataset.clearingDraft = "true";
  const finish = () => form.submit();
  try {
    const request = indexedDB.deleteDatabase("futureme");
    request.onsuccess = finish;
    request.onerror = finish;
    request.onblocked = finish;
  } catch {
    finish();
  }
});
