const createAppointment = require('../../lib/appointments/create');
const updateAppointment = require('../../lib/appointments/update');

module.exports = async (req, res) => {
  const pathname = new URL(req.url || '/', 'http://localhost').pathname;
  const prefix = '/api/appointments/';
  const dynamicPath = req.query?.path;
  const routePath = pathname.startsWith(prefix)
    ? pathname.slice(prefix.length).split('/').filter(Boolean)
    : Array.isArray(dynamicPath)
      ? dynamicPath
      : typeof dynamicPath === 'string'
        ? dynamicPath.split('/').filter(Boolean)
        : [];

  if (routePath.length === 1 && routePath[0] === 'create') {
    return createAppointment(req, res);
  }
  if (routePath.length === 1 && routePath[0] === 'update') {
    return updateAppointment(req, res);
  }
  return res.status(404).json({ error: 'Ruta de citas no encontrada.' });
};
