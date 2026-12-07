const Joi = require('joi');

// User Registration Schema
const registerSchema = Joi.object({
  name: Joi.string().trim().min(4).required(),
  email: Joi.string().trim().lowercase().email().min(6).required(),
  password: Joi.string().min(8).max(128).required(),
  company: Joi.string().trim().allow('', null).optional(),
  phone: Joi.string().trim().required(),
  address: Joi.string().trim().required(),
  base_currency: Joi.string().trim().required(),
});

// User Login Schema
const loginSchema = Joi.object({
  email: Joi.string().trim().lowercase().email().required(),
  password: Joi.string().min(1).max(128).required(),
});

const emailActionRequestSchema = Joi.object({ email: Joi.string().trim().lowercase().email().required() }).unknown(false);
const passwordResetSchema = Joi.object({
  token: Joi.string().min(32).max(256).required(),
  password: Joi.string().min(8).max(128).required(),
}).unknown(false);
const emailVerificationSchema = Joi.object({ token: Joi.string().min(32).max(256).required() }).unknown(false);

// User Edit Schema
const editSchema = Joi.object({
  company: Joi.string().trim().allow('', null).optional(),
  phone: Joi.string().trim().required(),
  address: Joi.string().trim().required(),
  base_currency: Joi.string().trim().required(),
});

module.exports = {
  registerSchema,
  loginSchema,
  editSchema,
  emailActionRequestSchema,
  passwordResetSchema,
  emailVerificationSchema
};
