const {
  authenticateStaff,
  auditActorHeaders,
  getServiceRoleKey,
  getSupabaseUrl,
  isConfigured,
  serviceRequest
} = require('../../lib/supabase-server');
const { touchPasswordChangedAt, touchStaffActivity } = require('../../lib/staff-activity');

const isUserId = (value) => typeof value === 'string'
  && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

const getSupabaseErrorMessage = async (response) => {
  const text = await response.text();
  if (!text) return `Supabase respondió con error HTTP ${response.status}.`;
  try {
    const data = JSON.parse(text);
    return data.message || data.msg || data.error_description || data.error || text;
  } catch {
    return text;
  }
};

module.exports = async (req, res) => {
  if (req.method !== 'PATCH') {
    res.setHeader('Allow', 'PATCH');
    return res.status(405).json({ error: 'Método no permitido.' });
  }
  if (!getServiceRoleKey()) {
    return res.status(503).json({
      error: 'Falta SUPABASE_SERVICE_ROLE_KEY (o STORAGE_SUPABASE_SERVICE_ROLE_KEY) en el entorno del servidor.'
    });
  }
  if (!isConfigured()) {
    return res.status(503).json({ error: 'El servidor no tiene configuradas las credenciales de Supabase.' });
  }

  try {
    const { userId, password, displayName, email, action } = req.body || {};
    const caller = await authenticateStaff(req, { allowInactive: action === 'activity' });
    if (!caller) return res.status(401).json({ error: 'Inicia sesión con una cuenta habilitada.' });

    if (action === 'activity') {
      const timestamp = await touchStaffActivity({
        userId: caller.id,
        entityId: caller.entity_id,
        entityType: caller.role
      });
      return res.status(200).json({ lastActiveAt: timestamp });
    }

    if (action === 'password-updated') {
      if (!['admin', 'barber', 'independent', 'developer'].includes(caller.role)) {
        return res.status(403).json({ error: 'Esta cuenta no puede cambiar su contraseña.' });
      }
      const timestamp = await touchPasswordChangedAt({
        userId: caller.id,
        entityId: caller.entity_id,
        entityType: caller.role,
        actor: caller
      });
      return res.status(200).json({ passwordChangedAt: timestamp });
    }

    if (caller.role !== 'developer') {
      return res.status(403).json({ error: 'Solo el desarrollador puede restablecer estas claves.' });
    }
    if (!isUserId(userId) || !['reset', 'revoke', 'activate', 'rename', 'change-email'].includes(action)) {
      return res.status(400).json({ error: 'La cuenta o la acción solicitada no es válida.' });
    }
    if (action === 'reset' && (typeof password !== 'string' || password.length < 8)) {
      return res.status(400).json({ error: 'La nueva contraseña debe tener al menos 8 caracteres.' });
    }
    if (action === 'rename' && (
      typeof displayName !== 'string'
      || !displayName.trim()
      || displayName.trim().length > 120
    )) {
      return res.status(400).json({ error: 'El nombre del perfil debe tener entre 1 y 120 caracteres.' });
    }
    if (action === 'change-email' && (
      typeof email !== 'string'
      || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())
      || email.trim().length > 254
    )) {
      return res.status(400).json({ error: 'Ingresa un correo de acceso válido.' });
    }
    const profiles = await serviceRequest(
      `user_profiles?select=id,role,entity_id,display_name&id=eq.${encodeURIComponent(userId)}&limit=1`
    );
    if (!profiles?.[0] || profiles[0].role === 'developer') {
      return res.status(404).json({ error: 'No se encontró una cuenta que pueda ser restablecida.' });
    }

    if (action === 'rename') {
      const updatedProfiles = await serviceRequest(`user_profiles?id=eq.${encodeURIComponent(userId)}`, {
        method: 'PATCH',
        headers: { Prefer: 'return=representation', ...auditActorHeaders(caller) },
        body: JSON.stringify({ display_name: displayName.trim() })
      });
      if (!updatedProfiles?.[0]) {
        return res.status(404).json({ error: 'No se encontró el perfil que se desea actualizar.' });
      }
      return res.status(200).json({ userId, displayName: updatedProfiles[0].display_name });
    }

    if (action === 'change-email') {
      const serviceRoleKey = getServiceRoleKey();
      const response = await fetch(`${getSupabaseUrl()}/auth/v1/admin/users/${encodeURIComponent(userId)}`, {
        method: 'PUT',
        headers: {
          apikey: serviceRoleKey,
          Authorization: `Bearer ${serviceRoleKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ email: email.trim().toLowerCase(), email_confirm: true })
      });
      if (!response.ok) {
        const message = await getSupabaseErrorMessage(response);
        return res.status(response.status).json({ error: message });
      }
      return res.status(200).json({ userId, email: email.trim().toLowerCase() });
    }

    const authPayload = action === 'reset'
      ? { password }
      : { ban_duration: action === 'revoke' ? '876000h' : 'none' };
    const updateProfileAccess = () => serviceRequest(`user_profiles?id=eq.${encodeURIComponent(userId)}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=minimal', ...auditActorHeaders(caller) },
      body: JSON.stringify({ disabled_at: action === 'revoke' ? new Date().toISOString() : null })
    });
    if (action === 'revoke') await updateProfileAccess();
    const serviceRoleKey = getServiceRoleKey();
    const response = await fetch(`${getSupabaseUrl()}/auth/v1/admin/users/${encodeURIComponent(userId)}`, {
      method: 'PUT',
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(authPayload)
    });
    if (!response.ok) {
      const message = await getSupabaseErrorMessage(response);
      return res.status(response.status).json({ error: message });
    }

    let passwordChangedAt;
    if (action === 'reset') {
      passwordChangedAt = await touchPasswordChangedAt({
        userId,
        entityId: profiles[0].entity_id,
        entityType: profiles[0].role,
        actor: caller
      });
    }
    if (action === 'activate') await updateProfileAccess();
    return res.status(200).json({
      userId,
      action,
      ...(passwordChangedAt ? { passwordChangedAt } : {})
    });
  } catch (error) {
    console.error('Credential reset failed:', error.message);
    return res.status(500).json({ error: error.message || 'No se pudo completar el cambio de acceso.' });
  }
};
