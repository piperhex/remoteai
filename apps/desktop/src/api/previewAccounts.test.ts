// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { activateAccount, deactivateAccount, fetchResetCredits, loadAccounts, loadDashboard,
  subscribeToBackendEvents } from "./backend";

it("keeps the preview dashboard and pet on the selected demo account", async () => {
  const changed = vi.fn();
  const unsubscribe = subscribeToBackendEvents(changed, vi.fn());
  try {
    const active = async () => (await loadAccounts()).find(account => account.active);
    expect((await active())?.plan).toBe("Plus");
    await activateAccount("demo-3");
    const pro = (await loadDashboard()).accounts.find(account => account.active);
    expect(pro).toEqual(await active());
    expect(pro?.plan).toBe("Pro");
    expect(pro?.usage?.primary).toBeUndefined();
    expect(pro?.usage?.secondary).toMatchObject({ windowMinutes: 10080, remainingPercent: 38 });
    expect((await fetchResetCredits("demo-3")).credits).toHaveLength(3);
    await activateAccount("demo-4");
    const free = await active();
    expect(free?.usage?.primary).toBeUndefined();
    expect(free?.usage?.secondary?.remainingPercent).toBe(53);
    expect((await fetchResetCredits("demo-4")).credits).toHaveLength(0);
    await deactivateAccount();
    expect(await active()).toBeUndefined();
    expect(changed).toHaveBeenCalledTimes(3);
  } finally {
    unsubscribe();
    localStorage.clear();
  }
});
