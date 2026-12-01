const crypto = require("crypto");

const PRODUCTS = {
  1: { name: "Bowl Verde & Fresco", price: 450 },
  2: { name: "Salada Energia", price: 380 },
  3: { name: "Sanduíche Natural", price: 250 },
  4: { name: "Bolo de Cenoura", price: 300 },
  5: { name: "Combo Bem-Estar", price: 550 },
  6: { name: "Prato da Horta", price: 500 },
  7: { name: "Sumo Natural de Laranja", price: 150 },
  8: { name: "Sumo Natural de Ananás", price: 150 },
  9: { name: "Sumo Natural de Melancia", price: 150 },
  10: { name: "Sumo Natural de Manga", price: 150 },
  11: { name: "Sumo Tropical Natural", price: 150 }
};

const PAYMENT_CONTACTS = {
  mpesa: "840000000",
  emola: "860000000"
};

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Método não permitido." });
  }

  try {
    const body = req.body || {};

    const customerName = String(body.customerName || "").trim();
    const customerPhone = String(body.customerPhone || "").trim();
    const customerArea = String(body.customerArea || "").trim();
    const fulfilment = body.fulfilment;
    const paymentMethod = body.paymentMethod;
    const paymentSms = String(body.paymentSms || "").trim();

    if (customerName.length < 2 || customerName.length > 100)
      return res.status(400).json({ error: "Nome inválido." });

    if (!/^[+0-9\s()-]{8,20}$/.test(customerPhone))
      return res.status(400).json({ error: "Contacto inválido." });

    if (customerArea.length < 2 || customerArea.length > 120)
      return res.status(400).json({ error: "Bairro inválido." });

    if (!["delivery", "pickup"].includes(fulfilment))
      return res.status(400).json({ error: "Seleccione entrega ou levantamento." });

    if (!["mpesa", "emola"].includes(paymentMethod))
      return res.status(400).json({ error: "Método de pagamento inválido." });

    if (paymentSms.length < 15 || paymentSms.length > 5000)
      return res.status(400).json({ error: "Cole o SMS completo de confirmação." });

    if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > 20)
      return res.status(400).json({ error: "Carrinho inválido." });

    const items = [];
    let subtotal = 0;

    for (const item of body.items) {
      const id = Number(item.id);
      const quantity = Number(item.quantity);
      const product = PRODUCTS[id];

      if (!product || !Number.isInteger(quantity) || quantity < 1 || quantity > 20)
        return res.status(400).json({ error: "Produto ou quantidade inválida." });

      const unitPrice = product.price;
      subtotal += unitPrice * quantity;

      items.push({
        id,
        name: product.name,
        quantity,
        unitPrice
      });
    }

    const deliveryFee = fulfilment === "delivery" ? 150 : 0;
    const total = subtotal + deliveryFee;

    const supabaseUrl = process.env.SUPABASE_URL;
    const secretKey =
      process.env.SUPABASE_SECRET_KEY ||
      process.env.SUPABASE_SERVICE_ROLE_KEY;

    if (!supabaseUrl || !secretKey) {
      return res.status(500).json({
        error: "Configuração do servidor incompleta."
      });
    }

    const orderCode = "ALQ-" + crypto.randomBytes(4).toString("hex").toUpperCase();

    const order = {
      order_code: orderCode,
      customer_name: customerName,
      customer_phone: customerPhone,
      customer_area: customerArea,
      fulfilment,
      payment_method: paymentMethod,
      payment_contact: PAYMENT_CONTACTS[paymentMethod],
      payment_sms: paymentSms,
      items,
      subtotal,
      delivery_fee: deliveryFee,
      total,
      order_status: "PENDING",
      payment_status: "PENDING"
    };

    const response = await fetch(
      supabaseUrl.replace(/\/$/, "") + "/rest/v1/orders",
      {
        method: "POST",
        headers: {
          "apikey": secretKey,
          "Content-Type": "application/json",
          "Prefer": "return=minimal"
        },
        body: JSON.stringify(order)
      }
    );

    if (!response.ok) {
      return res.status(502).json({
        error: "Não foi possível registar a encomenda. Tente novamente."
      });
    }

    return res.status(201).json({
      success: true,
      orderCode,
      status: "PENDING",
      total
    });

  } catch (error) {
    return res.status(500).json({
      error: "Erro interno ao processar a encomenda."
    });
  }
};
