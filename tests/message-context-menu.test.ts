/// <reference lib="dom" />
// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { MessageListPaneView, type MessageListState } from '../web/src/components/MessageListPane';

describe('message list context menu', () => {
  it('acts on the clicked message and dismisses with Escape', () => {
    document.body.innerHTML = `<section id="pane">
      <span id="mailbox-account-title"></span><span id="mailbox-server-subtitle"></span>
      <button id="mailbox-refresh-btn"></button><input id="message-search-input">
      <input type="checkbox" id="mailbox-select-all"><input type="checkbox" id="mailbox-unread-only">
      <input type="checkbox" id="mailbox-auto-refresh"><button id="mailbox-batch-delete-btn"></button>
      <ul id="message-list"></ul><p id="message-list-state"></p><div id="message-list-skeleton"></div>
      <button id="page-prev-btn"></button><button id="page-next-btn"></button><span id="page-info-text"></span>
      </section>`;
    const handlers = {
      onRefresh: vi.fn(), onToggleSelectAll: vi.fn(), onToggleMessageSelection: vi.fn(),
      onOpenMessage: vi.fn(), onBatchDelete: vi.fn(), onDeleteMessage: vi.fn(),
      onPageChange: vi.fn(), onUnreadOnlyChange: vi.fn(), onSearchChange: vi.fn(), onAutoRefreshChange: vi.fn(), onFolderChange: vi.fn(),
    };
    const view = new MessageListPaneView(document.querySelector('#pane')!, handlers);
    view.render({ account: { email: 'test@example.com' }, messages: [
      { uid: 10, subject: 'First', from: 'a', date: '', size: 1, seen: true },
      { uid: 20, subject: 'Second', from: 'b', date: '', size: 1, seen: true },
    ], total: 2, page: 1, pageSize: 20, loading: false, errorMessage: null,
    selectedUids: new Set([10]), activeMessageUid: null, unreadOnly: false, searchQuery: '', autoRefresh: true,
    mailbox: 'INBOX', mailboxes: [] } as unknown as MessageListState);
    const rows = document.querySelectorAll('.message-row');
    rows[1].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 30, clientY: 30 }));
    const menu = document.querySelector<HTMLElement>('[role="menu"]')!;
    expect(menu.hidden).toBe(false);
    const buttons = menu.querySelectorAll<HTMLButtonElement>('button');
    expect(buttons[1].textContent).toBe('选择邮件');
    buttons[2].click();
    expect(handlers.onDeleteMessage).toHaveBeenCalledWith(20);
    expect(handlers.onBatchDelete).not.toHaveBeenCalled();
    expect(menu.hidden).toBe(true);
    rows[0].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    expect(menu.querySelectorAll('button')[1].textContent).toBe('取消选择');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(menu.hidden).toBe(true);
  });
});
