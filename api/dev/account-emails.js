const {
  authenticateStaff,
  getServiceRoleKey,
  getSupabaseUrl,
  isConfigured,
  serviceRequest
} = require('../../lib/supabase-server');

const getAuthUsers = async () => {
  const pageSize = 1000;
  const users = [];
  for (let page = 1; ; page += 1) {
    const response = await fetch(
      `${getSupabaseUrl()}/auth/v1/admin/users?page=${page}&per_page=${pageSize}`,
      {
        headers: {
          apikey: getServiceRoleKey(),
          Authorization: `Bearer ${getServiceRoleKey()}`
        }
      }
    );
    const data = await response.json();
    if (!response.ok) throw new Error('Supabase Auth no pudo devolver los usuarios.');
    const pageUsers = Array.isArray(data?.users) ? data.users : [];
    users.push(...pageUsers);
    if (!pageUsers.length) return users;
  }
};

module.exports = async (req, res) => {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Método no permitido.' });
  }
  if (!isConfigured()) {
    return res.status(503).json({ error: 'El servidor no tiene configuradas las credenciales de Supabase.' });
  }

  try {
    const caller = await authenticateStaff(req);
    if (!caller) return res.status(401).json({ error: 'Inicia sesión con una cuenta habilitada.' });
    if (caller.role !== 'developer') {
      return res.status(403).json({ error: 'Solo el desarrollador puede consultar correos de cuentas.' });
    }

    const profileIds = new Set();
    const pageSize = 1000;
    for (let offset = 0; ; offset += pageSize) {
      const profiles = await serviceRequest(
        `user_profiles?select=id&role=neq.developer&limit=${pageSize}&offset=${offset}`
      );
      (profiles || []).forEach(profile => profileIds.add(profile.id));
      if (!profiles || profiles.length < pageSize) break;
    }
    const users = await getAuthUsers();
    const userEmails = users
      .filter(user => profileIds.has(user.id) && typeof user.email === 'string')
      .map(user => ({ userId: user.id, email: user.email }));

    return res.status(200).json({ userEmails });
  } catch (error) {
    console.error('Developer account email lookup failed:', error.message);
    return res.status(500).json({ error: 'No se pudieron cargar los correos de las cuentas.' });
  }
};
