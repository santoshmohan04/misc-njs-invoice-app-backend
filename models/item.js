const mongoose = require("mongoose");
const Schema = mongoose.Schema
const _ = require("lodash")

const ItemSchema = new Schema({
    name: {
        type: String,
        trim: true,
        required: true,
        unique: true,
        minlength: 4
    },
    price: {
        type: Schema.Types.Decimal128,
        required: true,
        min: 0,
    },
    taxRateBps: {
        type: Number,
        required: true,
        min: 0,
        max: 10000,
        default: 0,
        validate: { validator: Number.isInteger, message: 'Tax rate must be an integer number of basis points' },
    },
    description: {
        type: String,
        trim: true,
        required: false,
    },
    merchant: {
        type: Schema.ObjectId,
        ref: 'User'
    }
})

ItemSchema.index({ merchant: 1, name: 1, _id: 1 }, { name: 'merchant_name_id_asc' });

ItemSchema.methods.toJSON = function () {
    const item = this;
    const itemObject = item.toObject();
    itemObject.price = itemObject.price == null ? null : itemObject.price.toString();
    return _.pick(itemObject, ["_id", "name", "price", "taxRateBps", "description", "merchant"]);
}

const Item = mongoose.model('Item', ItemSchema, 'items')

module.exports = {Item};
