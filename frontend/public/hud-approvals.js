/* APPROVAL NEEDED box above the chat: actions of the agent that wait for a yes or no (/v1/approvals). */
/* exported startApprovals */
const approvalBox = JarvisHud.newElement('div');
approvalBox.id = 'apvBox';
document.body.append(approvalBox);
/** @type {?string} */
let shownApprovals = null; // ids of the actions in the box; null = draw it again

function placeApprovalBox() {
  approvalBox.style.bottom = innerHeight * 0.27 + 'px';
  approvalBox.style.fontSize = (14 * innerHeight) / 1440 + 'px';
}

/** @typedef {{id: string, description: string}} ApprovalRequest */
/** @param {ApprovalRequest} action */
function approvalRow(action) {
  const row = JarvisHud.newElement('div', 'apvR');
  const approve = JarvisHud.newElement('button', 'apvY', 'APPROVE');
  const deny = JarvisHud.newElement('button', 'apvN', 'DENY');
  approve.onclick = () => answerApproval(action.id, 'approve');
  deny.onclick = () => answerApproval(action.id, 'deny');
  row.append(JarvisHud.newElement('span', 'apvD', action.description + '  [' + action.id + ']'), approve, deny);
  return row;
}

async function pollApprovals() {
  let actions;
  try {
    const response = await fetch('/v1/approvals/pending');
    if (!response.ok) return;
    actions = (await response.json()).actions || [];
  } catch {
    return; // approvals service offline: try again next poll
  }
  const ids = actions.map((action) => action.id).join(',');
  if (ids === shownApprovals) return;
  shownApprovals = ids;
  approvalBox.replaceChildren(JarvisHud.newElement('div', 'apvT', 'APPROVAL NEEDED'), ...actions.map(approvalRow));
  approvalBox.style.display = actions.length ? 'block' : 'none';
}

/** @param {string} id  @param {'approve' | 'deny'} answer */
async function answerApproval(id, answer) {
  try {
    const response = await fetch('/v1/approvals/' + encodeURIComponent(id) + '/' + answer, { method: 'POST' });
    if (!response.ok) throw new Error('HTTP ' + response.status);
  } catch (error) {
    add('sys', 'Approval not sent: ' + error.message);
  }
  shownApprovals = null; // what is really open now
  pollApprovals();
}

function startApprovals() {
  placeApprovalBox();
  addEventListener('resize', placeApprovalBox);
  pollApprovals();
  setInterval(pollApprovals, 2000);
}
