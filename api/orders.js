const crypto = require("crypto");
const { db, promotionState } = require("./_lib/engagement");

const PAYMENT_CONTACTS = {
  mpesa: "847455819",
  emola: "877455819"
};

function money(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

function sanitizePaymentSms(value) {
  return String(value || "")
    .replace(/\s*e\s+a\s+taxa\s+(?:foi|é)\s+de\s+[\d.,]+\s*MT\.?/gi, "")
    .replace(/\bTaxa\s*:\s*[\d.,]+\s*MT\.?/gi, "")
    .replace(/\s+\b(?:o\s+)?(?:(?:teu|tua|seu|sua)\s+)?(?:novo\s+)?saldo\b[\s\S]*$/i, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\s+([,.!?])/g, "$1")
    .replace(/\s{2,}/g, " ")
    .trim();
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({
      error: "Método não permitido."
    });
  }

  try {
    const body = req.body || {};

    const customerName = String(body.customerName || "").trim();
    const customerPhone = String(body.customerPhone || "").trim();
    const customerArea = String(body.customerArea || "").trim();
    const fulfilment = body.fulfilment;
    const paymentMethod = body.paymentMethod;
    const paymentSms = sanitizePaymentSms(body.paymentSms);

    if (customerName.length < 2 || customerName.length > 100) {
      return res.status(400).json({
        error: "Nome inválido."
      });
    }

    if (!/^[+0-9\s()-]{8,20}$/.test(customerPhone)) {
      return res.status(400).json({
        error: "Contacto inválido."
      });
    }

    if (customerArea.length < 2 || customerArea.length > 120) {
      return res.status(400).json({
        error: "Bairro inválido."
      });
    }

    if (!["delivery", "pickup"].includes(fulfilment)) {
      return res.status(400).json({
        error: "Seleccione entrega ou levantamento."
      });
    }

    if (!["mpesa", "emola"].includes(paymentMethod)) {
      return res.status(400).json({
        error: "Método de pagamento inválido."
      });
    }

    if (paymentSms.length < 15 || paymentSms.length > 5000) {
      return res.status(400).json({
        error: "Cole o SMS completo de confirmação."
      });
    }

    const hasPaymentAmount =
      /Transferiste\s+(?:\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d+(?:[.,]\d{1,2})?)\s*MT/i.test(paymentSms);

    const hasPaymentIdentifier = paymentMethod === "emola"
      ? /ID\s+da\s+transa(?:c|ç)(?:a|ã)o\s+[A-Z0-9.]+/i.test(paymentSms)
      : /Confirmado\s+[A-Z0-9]+/i.test(paymentSms);

    if (!hasPaymentAmount || !hasPaymentIdentifier) {
      return res.status(400).json({
        error: "Comprovativo incompleto. Cole novamente toda a mensagem de confirmação."
      });
    }

    if (
      !Array.isArray(body.items) ||
      body.items.length < 1 ||
      body.items.length > 20
    ) {
      return res.status(400).json({
        error: "Carrinho inválido."
      });
    }

    const requestedItems = [];
    const uniqueIds = new Set();

    for (const item of body.items) {
      const id = Number(item.id);
      const quantity = Number(item.quantity);

      if (
        !Number.isInteger(id) ||
        id < 1 ||
        !Number.isInteger(quantity) ||
        quantity < 1 ||
        quantity > 20
      ) {
        return res.status(400).json({
          error: "Produto ou quantidade inválida."
        });
      }

      requestedItems.push({ id, quantity });
      uniqueIds.add(id);
    }

    const supabaseUrl = process.env.SUPABASE_URL;
    const secretKey =
      process.env.SUPABASE_SECRET_KEY ||
      process.env.SUPABASE_SERVICE_ROLE_KEY;

    if (!supabaseUrl || !secretKey) {
      return res.status(500).json({
        error: "Configuração do servidor incompleta."
      });
    }

    // Consultar a promoção directamente na base de dados.
    const promotionRows = await db(
      "promotion_settings?select=enabled,discount_percent,start_time,end_time,days_of_week,message,timezone&id=eq.1&limit=1"
    );

    if (!Array.isArray(promotionRows) || !promotionRows[0]) {
      return res.status(502).json({
        error: "Não foi possível validar a promoção. Tente novamente."
      });
    }

    const promotion = promotionState(promotionRows[0]);

    // Consultar preços e disponibilidade directamente na base de dados.
    const ids = Array.from(uniqueIds);

    const productUrl = new URL(
      supabaseUrl.replace(/\/$/, "") + "/rest/v1/products"
    );

    productUrl.searchParams.set(
      "select",
      "id,name,price,available,promotion_eligible"
    );

    productUrl.searchParams.set(
      "id",
      "in.(" + ids.join(",") + ")"
    );

    const productsResponse = await fetch(productUrl, {
      headers: {
        apikey: secretKey,
        Authorization: "Bearer " + secretKey
      }
    });

    if (!productsResponse.ok) {
      return res.status(502).json({
        error: "Não foi possível validar os preços. Tente novamente."
      });
    }

    const databaseProducts = await productsResponse.json();

    const productMap = new Map(
      databaseProducts.map(product => [
        Number(product.id),
        product
      ])
    );

    if (productMap.size !== uniqueIds.size) {
      return res.status(400).json({
        error: "Um ou mais produtos já não existem no catálogo."
      });
    }

    const items = [];
    let subtotal = 0;
    let originalSubtotal = 0;
    let discountTotal = 0;

    for (const requested of requestedItems) {
      const product = productMap.get(requested.id);

      if (!product || product.available !== true) {
        return res.status(400).json({
          error: "Um dos produtos já não está disponível."
        });
      }

      const originalUnitPrice = money(product.price);

      if (
        !Number.isFinite(originalUnitPrice) ||
        originalUnitPrice < 0
      ) {
        return res.status(502).json({
          error: "Preço inválido no catálogo. Contacte a loja."
        });
      }

      const discountPercent =
        promotion.active && product.promotion_eligible === true
          ? promotion.percent
          : 0;

      // Arredondar o preço unitário da mesma forma que o catálogo.
      const unitPrice = money(
        originalUnitPrice * (1 - discountPercent / 100)
      );

      const unitDiscount = money(
        originalUnitPrice - unitPrice
      );

      const lineSubtotal = money(
        unitPrice * requested.quantity
      );

      const lineOriginalSubtotal = money(
        originalUnitPrice * requested.quantity
      );

      const lineDiscount = money(
        unitDiscount * requested.quantity
      );

      subtotal = money(subtotal + lineSubtotal);
      originalSubtotal = money(
        originalSubtotal + lineOriginalSubtotal
      );
      discountTotal = money(discountTotal + lineDiscount);

      items.push({
        id: requested.id,
        name: product.name,
        quantity: requested.quantity,
        unitPrice,
        originalUnitPrice,
        discountPercent,
        discountAmount: unitDiscount,
        lineDiscountAmount: lineDiscount
      });
    }

    // A entrega permanece fixa e nunca recebe desconto.
    const deliveryFee = fulfilment === "delivery" ? 150 : 0;

    const total = money(subtotal + deliveryFee);

    const orderCode =
      "ALQ-" + crypto.randomBytes(4).toString("hex").toUpperCase();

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
          apikey: secretKey,
          Authorization: "Bearer " + secretKey,
          "Content-Type": "application/json",
          Prefer: "return=minimal"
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
      subtotal,
      originalSubtotal,
      discountTotal,
      deliveryFee,
      total,
      promotion: {
        active: promotion.active,
        percent: promotion.percent
      }
    });

  } catch (error) {
    console.error("Erro ao processar encomenda:", error.message);

    return res.status(500).json({
      error: "Erro interno ao processar a encomenda."
    });
  }
};
