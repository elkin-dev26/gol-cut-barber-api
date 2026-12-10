const {
  authenticateStaff,
  auditActorHeaders,
  isConfigured,
  serviceRequest
} = require('../supabase-server');

const isId = (value) => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(value);
const isImage = (value) => value === ''
  || (typeof value === 'string'
    && value.length <= 165000
    && /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(value));
const isProfileImageMap = (value, profileId) => (
  value
  && typeof value === 'object'
  && !Array.isArray(value)
  && Object.keys(value).length === 1
  && Object.keys(value)[0] === profileId
  && isImage(value[profileId])
);
const allowedSettings = new Set([
  'products',
  'services',
  'incentives',
  'chairFeeConfig',
  'slotDuration',
  'independentServices',
  'independentLogos',
  'independentSupplies',
  'profilePhotos',
  'logo',
  'developerAccountVisible',
  'developerAccountVisibilityManuallySet'
]);

module.exports = async (req, res) => {
  if (!['GET', 'PATCH'].includes(req.method)) {
    res.setHeader('Allow', 'GET, PATCH');
    return res.status(405).json({ error: 'Método no permitido.' });
  }
  if (!isConfigured()) {
    return res.status(503).json({ error: 'El servidor no tiene configuradas las credenciales de Supabase.' });
  }

  res.setHeader('Cache-Control', 'no-store');
  try {
    const caller = await authenticateStaff(req);
    if (!caller || !['admin', 'barber', 'developer', 'independent'].includes(caller.role)) {
      return res.status(403).json({ error: 'No tienes permiso para consultar esta configuración.' });
    }

    const id = req.method === 'GET' ? String(req.query?.id || '') : req.body?.id;
    if (!isId(id)) return res.status(400).json({ error: 'Se requiere un ID de sede válido.' });
    if (['admin', 'barber', 'independent'].includes(caller.role) && caller.tenant_id !== id) {
      return res.status(403).json({ error: 'Solo puedes modificar la configuración de tu propia sede.' });
    }

    if (req.method === 'GET') {
      const tenants = await serviceRequest(
        `tenants?select=id,app_settings&id=eq.${encodeURIComponent(id)}&limit=1`
      );
      if (!tenants?.[0]) return res.status(404).json({ error: 'No se encontró la sede.' });
      const settings = tenants[0].app_settings || {};
      if (caller.role === 'independent') {
        return res.status(200).json({
          settings: {
            independentServices: {
              [caller.entity_id]: settings.independentServices?.[caller.entity_id] || []
            },
            independentLogos: {
              [caller.entity_id]: settings.independentLogos?.[caller.entity_id] || ''
            },
            independentSupplies: {
              [caller.entity_id]: settings.independentSupplies?.[caller.entity_id] || []
            },
            profilePhotos: {
              [caller.id]: settings.profilePhotos?.[caller.id] || ''
            },
            saasMembership: settings.saasMembership || {},
            ...(Object.prototype.hasOwnProperty.call(settings, 'developerAccountVisible')
              ? { developerAccountVisible: settings.developerAccountVisible }
              : {}),
            ...(Object.prototype.hasOwnProperty.call(settings, 'developerAccountVisibilityManuallySet')
              ? { developerAccountVisibilityManuallySet: settings.developerAccountVisibilityManuallySet }
              : {})
          }
        });
      }
      if (caller.role === 'barber') {
        return res.status(200).json({
          settings: {
            profilePhotos: {
              [caller.id]: settings.profilePhotos?.[caller.id] || ''
            }
          }
        });
      }
      return res.status(200).json({ settings });
    }

    const settings = req.body?.settings;
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
      return res.status(400).json({ error: 'La configuración enviada no es válida.' });
    }
    const keys = Object.keys(settings);
    if (!keys.length || keys.some(key => !allowedSettings.has(key)) || Buffer.byteLength(JSON.stringify(settings), 'utf8') > 200000) {
      return res.status(400).json({ error: 'La configuración contiene campos no permitidos o supera el tamaño máximo.' });
    }
    if (caller.role === 'independent') {
      const validEntityMap = (value, isValid) => (
        value
        && typeof value === 'object'
        && !Array.isArray(value)
        && Object.keys(value).length === 1
        && Object.keys(value)[0] === caller.entity_id
        && isValid(value[caller.entity_id])
      );
      const validServices = !Object.prototype.hasOwnProperty.call(settings, 'independentServices')
        || validEntityMap(settings.independentServices, Array.isArray);
      const validLogos = !Object.prototype.hasOwnProperty.call(settings, 'independentLogos')
        || validEntityMap(settings.independentLogos, isImage);
      const validSupplies = !Object.prototype.hasOwnProperty.call(settings, 'independentSupplies')
        || validEntityMap(settings.independentSupplies, Array.isArray);
      const validPhotos = !Object.prototype.hasOwnProperty.call(settings, 'profilePhotos')
        || isProfileImageMap(settings.profilePhotos, caller.id);
      const validDeveloperAccountVisibility = !Object.prototype.hasOwnProperty.call(settings, 'developerAccountVisible')
        || typeof settings.developerAccountVisible === 'boolean';
      const validDeveloperAccountVisibilityManual = !Object.prototype.hasOwnProperty.call(settings, 'developerAccountVisibilityManuallySet')
        || typeof settings.developerAccountVisibilityManuallySet === 'boolean';
      if (keys.some(key => !['independentServices', 'independentLogos', 'independentSupplies', 'profilePhotos', 'developerAccountVisible', 'developerAccountVisibilityManuallySet'].includes(key))
        || !validServices || !validLogos || !validSupplies || !validPhotos
        || !validDeveloperAccountVisibility || !validDeveloperAccountVisibilityManual) {
        return res.status(403).json({ error: 'Solo puedes guardar ajustes válidos de tu perfil independiente.' });
      }
    }
    if (caller.role === 'barber' && (
      keys.some(key => key !== 'profilePhotos')
      || (Object.prototype.hasOwnProperty.call(settings, 'profilePhotos')
        && !isProfileImageMap(settings.profilePhotos, caller.id))
    )) {
      return res.status(403).json({ error: 'Solo puedes guardar la foto de tu propio perfil.' });
    }
    if (caller.role === 'admin' && Object.prototype.hasOwnProperty.call(settings, 'profilePhotos')
      && !isProfileImageMap(settings.profilePhotos, caller.id)) {
      return res.status(403).json({ error: 'Solo puedes guardar la foto de tu propio perfil.' });
    }
    if (Object.prototype.hasOwnProperty.call(settings, 'profilePhotos')) {
      const photos = settings.profilePhotos;
      const photosAreValid = photos
        && typeof photos === 'object'
        && !Array.isArray(photos)
        && Object.entries(photos).every(([profileId, image]) => (
          /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(profileId)
          && isImage(image)
        ));
      if (!photosAreValid) {
        return res.status(400).json({ error: 'Las fotos de perfil deben ser imágenes PNG, JPG o WebP válidas.' });
      }
    }
    if (Object.prototype.hasOwnProperty.call(settings, 'logo') && !isImage(settings.logo)) {
      return res.status(400).json({ error: 'El logo debe ser una imagen PNG, JPG o WebP válida.' });
    }
    if (Object.prototype.hasOwnProperty.call(settings, 'developerAccountVisible')
      && typeof settings.developerAccountVisible !== 'boolean') {
      return res.status(400).json({ error: 'La visibilidad de los datos de pago debe ser verdadera o falsa.' });
    }
    if (Object.prototype.hasOwnProperty.call(settings, 'developerAccountVisibilityManuallySet')
      && typeof settings.developerAccountVisibilityManuallySet !== 'boolean') {
      return res.status(400).json({ error: 'La preferencia manual de visibilidad debe ser verdadera o falsa.' });
    }

    const updated = await serviceRequest('rpc/update_tenant_app_settings', {
      method: 'POST',
      headers: auditActorHeaders(caller),
      body: JSON.stringify({ target_tenant_id: id, settings_patch: settings })
    });
    if (!updated) return res.status(404).json({ error: 'No se encontró la sede.' });
    return res.status(200).json({ settings: Array.isArray(updated) ? updated[0] : updated });
  } catch (error) {
    console.error('Tenant settings update failed:', error.message);
    return res.status(500).json({ error: 'No se pudo guardar la configuración de la sede.' });
  }
};
