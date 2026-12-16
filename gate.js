// أي نظام يقدر يمنع أنظمة الرتب التلقائية من إعطاء رتبة معينة (زي التحقق)
const gates = new Set();
const addGate = (fn) => { gates.add(fn); return () => gates.delete(fn); };
function checkGates(member, role) {
  for (const gate of gates) {
    const reason = gate(member, role);
    if (reason) return reason;
  }
  return null;
}
module.exports = { addGate, checkGates };
