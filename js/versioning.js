(function (app) {
  'use strict';

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function unresolvedIds(plan) {
    return Array.isArray(plan && plan.unresolvedOccurrenceIds) ? plan.unresolvedOccurrenceIds.filter(function (id) { return typeof id === 'string' && id; }) : [];
  }

  function canConfirm(plan) {
    return unresolvedIds(plan).length === 0;
  }

  function activeMoves(state) {
    return clone(state.confirmedPlans.filter(function (plan) { return !plan.reverted; }).reduce(function (moves, plan) { return moves.concat(plan.moves); }, []));
  }

  function createDraft(state, plan, reason, notes) {
    var draft = { id: 'draft-' + Date.now(), status: 'draft', leaveRequestIds: (plan.leaveRequestIds || []).slice(), affectedOccurrenceIds: (plan.affectedOccurrenceIds || []).slice(), moves: clone(plan.moves || []), unresolvedOccurrenceIds: unresolvedIds(plan), scoreSummary: clone(plan.scoreSummary || {}), reason: reason || '', notes: notes || '', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    state.drafts.push(draft);
    return draft;
  }

  function confirmDraft(state, draftId) {
    var draft = state.drafts.find(function (item) { return item.id === draftId; });
    if (!draft) { return { ok: false, error: '未找到草稿。' }; }
    if (!canConfirm(draft)) { return { ok: false, error: '当前草稿尚未覆盖全部请假课程，不能确认并应用。' }; }
    var number = state.versions.length + 1;
    var versionMoves = clone(draft.moves);
    var version = { versionNumber: 'V' + number, timestamp: new Date().toISOString(), actionType: 'confirm', sourceDraftId: draft.id, leaveRequests: draft.leaveRequestIds.slice(), moves: versionMoves, reason: draft.reason, notes: draft.notes, stateSnapshot: { activeMoves: activeMoves(state).concat(clone(versionMoves)) } };
    state.confirmedPlans.push({ id: 'confirmed-' + number, versionNumber: version.versionNumber, moves: clone(versionMoves), reverted: false });
    state.versions.push(version);
    state.drafts = state.drafts.filter(function (item) { return item.id !== draftId; });
    return { ok: true, version: version };
  }

  function createDraftFromVersion(state, versionNumber) {
    var version = state.versions.find(function (item) { return item.versionNumber === versionNumber; });
    return version ? createDraft(state, version, version.reason, version.notes) : null;
  }

  function revertVersion(state, versionNumber, reason) {
    var plan = state.confirmedPlans.find(function (item) { return item.versionNumber === versionNumber && !item.reverted; });
    if (!plan) { return { ok: false, error: '该版本不存在或已撤销。' }; }
    plan.reverted = true;
    var version = { versionNumber: 'V' + (state.versions.length + 1), timestamp: new Date().toISOString(), actionType: 'revert', sourceDraftId: null, revertedVersion: versionNumber, leaveRequests: [], moves: [], reason: reason || '', notes: '', stateSnapshot: { activeMoves: activeMoves(state) } };
    state.versions.push(version);
    return { ok: true, version: version };
  }

  function diff(moves) {
    return moves.map(function (move) { return { before: '调整前：' + move.fromDate + ' ' + move.fromPeriod + ' ' + move.grade + move.subject + ' ' + move.teacher, after: '调整后：' + move.toDate + ' ' + move.toPeriod + ' ' + move.grade + move.subject + ' ' + move.teacher }; });
  }

  app.versioning = { activeMoves: activeMoves, createDraft: createDraft, confirmDraft: confirmDraft, createDraftFromVersion: createDraftFromVersion, revertVersion: revertVersion, diff: diff, unresolvedIds: unresolvedIds, canConfirm: canConfirm };
}(window.CourseScheduler));
